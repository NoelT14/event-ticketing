import { getQueueToken } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Job, Queue } from 'bullmq';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJob,
} from '../src/auth/password-reset.constants.js';
import { PasswordResetService } from '../src/auth/password-reset.service.js';
import { mailConfig } from '../src/config/mail.config.js';
import { MailService } from '../src/mail/mail.service.js';
import { MaintenanceProcessor } from '../src/queue/maintenance.processor.js';
import { PURGE_EXPIRED_TOKENS } from '../src/queue/queue.constants.js';
import { createTestApp } from './create-test-app.js';
import {
  deleteEmailsTo,
  emailsTo,
  resetTokenIn,
  textOf,
} from './support/mailpit.js';
import { closeTransactions, openTransactions } from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const NEW_PASSWORD = 'a-brand-new-password';
const REFUSED = 'Invalid or expired reset link';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// Truncates the users table, which cascades to both token tables.
describe('Password reset (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let queue: Queue<PasswordResetJob>;
  let passwordReset: PasswordResetService;
  let mail: MailService;

  // A fresh address per test: the one-a-minute cooldown outlives a test.
  let email: string;
  let addresses: string[];

  function newAddress(): string {
    const address = `reset-${randomUUID()}@example.com`;

    addresses.push(address);

    return address;
  }

  async function register(address = email): Promise<void> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: address, password: PASSWORD })
      .expect(201);
  }

  function login(password: string): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password });
  }

  function requestReset(address = email): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/auth/password-reset')
      .send({ email: address });
  }

  function confirm(token: string, password = NEW_PASSWORD): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/confirm')
      .send({ token, password });
  }

  // Under the 5 s test timeout, so a missing email fails as an assertion, not a timeout.
  async function waitUntil(
    check: () => Promise<boolean>,
    timeoutMs = 4000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await check()) {
        return true;
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return false;
  }

  async function jobsFor(address: string): Promise<Job<PasswordResetJob>[]> {
    const jobs = await queue.getJobs([
      'waiting',
      'delayed',
      'active',
      'completed',
      'failed',
    ]);

    return jobs.filter((job) => job.data.email === address);
  }

  // What the worker reported once this address's job completed.
  async function jobResult(address = email): Promise<unknown> {
    let finished: Job<PasswordResetJob> | undefined;

    await waitUntil(async () => {
      const jobs = await jobsFor(address);

      finished = jobs.find((job) => job.finishedOn !== undefined);

      return finished !== undefined;
    });

    return finished?.returnvalue;
  }

  // The text of the newest of `count` emails to this address.
  async function emailText(address = email, count = 1): Promise<string> {
    expect(
      await waitUntil(async () => (await emailsTo(address)).length >= count),
    ).toBe(true);

    const [newest] = await emailsTo(address);

    return textOf(newest);
  }

  async function linkFor(address = email): Promise<string> {
    await requestReset(address).expect(202);

    return resetTokenIn(await emailText(address));
  }

  async function countOf(table: string): Promise<number> {
    const rows: { count: string }[] = await dataSource.query(
      `SELECT count(*) FROM ${table}`,
    );

    return Number(rows[0].count);
  }

  async function lockWaiters(): Promise<number> {
    const rows: { count: string }[] = await dataSource.query(
      `SELECT count(*) FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );

    return Number(rows[0].count);
  }

  // The app's clock, which is the one the service compares against.
  async function expire(address: string): Promise<void> {
    await dataSource.query(
      `UPDATE password_reset_tokens SET expires_at = $1
        WHERE user_id = (SELECT id FROM users WHERE email = $2)`,
      [new Date(Date.now() - 1000), address],
    );
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    queue = app.get<Queue<PasswordResetJob>>(
      getQueueToken(PASSWORD_RESET_QUEUE),
    );
    passwordReset = app.get(PasswordResetService);
    mail = app.get(MailService);
  });

  beforeEach(async () => {
    addresses = [];
    email = newAddress();

    await dataSource.query('TRUNCATE TABLE users CASCADE');
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    for (const address of addresses) {
      await deleteEmailsTo(address);
    }
  });

  afterAll(async () => {
    await queue.drain(true);
    await app.close();
  });

  describe('requesting a link', () => {
    it('answers 202 and emails a link whose token is stored only as a hash', async () => {
      await register();

      const response = await requestReset().expect(202);

      expect(response.body).toEqual({});

      const text = await emailText();
      const token = resetTokenIn(text);
      const { frontendUrl } = app.get<ConfigType<typeof mailConfig>>(
        mailConfig.KEY,
      );

      expect(text).toContain(`${frontendUrl}/reset-password#token=${token}`);
      expect(text).toContain('within 30 minutes');
      expect(
        await dataSource.query('SELECT token_hash FROM password_reset_tokens'),
      ).toEqual([{ token_hash: sha256(token) }]);

      // The queue carries the address, never a token.
      expect((await jobsFor(email)).map((job) => job.data)).toEqual([
        { email },
      ]);
    });

    it('answers 202 for an unknown address too, and sends nothing', async () => {
      const unknown = newAddress();

      const response = await requestReset(unknown).expect(202);

      expect(response.body).toEqual({});
      expect(await jobResult(unknown)).toEqual({ sent: false });
      expect(await emailsTo(unknown)).toEqual([]);
      expect(await countOf('password_reset_tokens')).toBe(0);
    });

    it('sends one email per address however often it is asked', async () => {
      await register();

      await requestReset().expect(202);
      await requestReset().expect(202);
      await requestReset().expect(202);

      expect(await jobResult()).toEqual({ sent: true });
      expect(await jobsFor(email)).toHaveLength(1);
      expect(await emailsTo(email)).toHaveLength(1);
    });

    it('answers 503 the same way for every address when the queue does not answer', async () => {
      await register();

      vi.spyOn(queue, 'add').mockReturnValue(new Promise<never>(() => undefined));

      const known = await requestReset().expect(503);
      const unknown = await requestReset(newAddress()).expect(503);

      expect(known.body.message).toBe(unknown.body.message);
    });

    it('rejects something that is not an email address', async () => {
      await requestReset('not-an-email').expect(400);
    });
  });

  describe('confirming', () => {
    it('sets the new password: the old one stops working, the new one signs in', async () => {
      await register();

      await confirm(await linkFor()).expect(204);

      await login(PASSWORD).expect(401);
      await login(NEW_PASSWORD).expect(200);
    });

    it('ends every session of the account', async () => {
      await register();

      const sessions = [
        await login(PASSWORD).expect(200),
        await login(PASSWORD).expect(200),
      ].map((response) => {
        const raw = response.headers['set-cookie'];
        const cookies = Array.isArray(raw) ? raw : [raw];

        return String(cookies[0]).split(';')[0];
      });

      await confirm(await linkFor()).expect(204);

      for (const cookie of sessions) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/refresh')
          .set('Cookie', cookie)
          .expect(401);
      }
    });

    it('works once', async () => {
      await register();

      const token = await linkFor();

      await confirm(token).expect(204);

      const second = await confirm(token, 'yet-another-password').expect(400);

      expect(second.body.message).toBe(REFUSED);
      await login(NEW_PASSWORD).expect(200);
    });

    it('refuses an expired link and leaves the password alone', async () => {
      await register();

      const token = await linkFor();

      await expire(email);

      const response = await confirm(token).expect(400);

      expect(response.body.message).toBe(REFUSED);
      await login(PASSWORD).expect(200);
    });

    it('refuses a token it never issued, with the same answer', async () => {
      const response = await confirm(
        randomBytes(32).toString('base64url'),
      ).expect(400);

      expect(response.body.message).toBe(REFUSED);
    });

    it('lets exactly one of many concurrent confirmations through', async () => {
      await register();

      const token = await linkFor();
      const [holder] = await openTransactions(dataSource, 1);
      let statuses: number[] = [];

      try {
        // Every confirmation queues behind this lock, so all of them reach the row at once.
        await holder.query('SELECT id FROM password_reset_tokens FOR UPDATE');

        const pending = Array.from(
          { length: 5 },
          async () => (await confirm(token)).status,
        );

        expect(await waitUntil(async () => (await lockWaiters()) === 5)).toBe(
          true,
        );
        await holder.rollbackTransaction();
        statuses = await Promise.all(pending);
      } finally {
        await closeTransactions([holder]);
      }

      expect(statuses.filter((status) => status === 204)).toHaveLength(1);
      expect(statuses.filter((status) => status === 400)).toHaveLength(4);
    });

    it('keeps the link when the new password breaks the policy', async () => {
      await register();

      const token = await linkFor();
      const response = await confirm(token, 'short').expect(400);

      expect(response.body.details[0].field).toBe('password');
      await confirm(token).expect(204);
    });

    it('honours only the newest link', async () => {
      await register();

      await passwordReset.sendLink(email);
      const older = resetTokenIn(await emailText(email, 1));

      await passwordReset.sendLink(email);
      await emailText(email, 2);

      // Not "the newest": Mailpit's receive stamps do not always follow send order.
      const tokens = await Promise.all(
        (await emailsTo(email)).map(async (message) =>
          resetTokenIn(await textOf(message)),
        ),
      );
      const newer = tokens.find((token) => token !== older);

      if (newer === undefined) {
        throw new Error('The second email carried the first link again');
      }

      await confirm(older).expect(400);
      await confirm(newer).expect(204);
    });
  });

  describe('the job', () => {
    it('retries a failed send with a fresh link, and that link works', async () => {
      await register();

      vi.spyOn(mail, 'send').mockRejectedValueOnce(new Error('SMTP down'));

      await requestReset().expect(202);

      expect(await jobResult()).toEqual({ sent: true });

      const token = resetTokenIn(await emailText());

      expect(await emailsTo(email)).toHaveLength(1);
      expect(await countOf('password_reset_tokens')).toBe(1);
      await confirm(token).expect(204);
    });
  });

  describe('purge', () => {
    it('the hourly maintenance job removes expired links and keeps live ones', async () => {
      const expired = newAddress();

      await register();
      await register(expired);
      await passwordReset.sendLink(email);
      await passwordReset.sendLink(expired);
      await expire(expired);

      const result = await app
        .get(MaintenanceProcessor)
        .process({ name: PURGE_EXPIRED_TOKENS } as Job);

      expect(result.resetTokens).toBe(1);
      expect(
        await dataSource.query(
          'SELECT u.email FROM password_reset_tokens t JOIN users u ON u.id = t.user_id',
        ),
      ).toEqual([{ email }]);
    });
  });
});
