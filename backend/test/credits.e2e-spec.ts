import type { ConfigType } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { appConfig } from '../src/config/app.config.js';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

interface Account {
  id: string;
  token: string;
}

// Truncates users, organizations, events and ticket_types.
describe('Credits (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  // Read from config rather than hard-coded, so this suite tests the wiring
  // from env to response instead of a literal that could drift.
  let startingCredits: number;

  let admin: Account;
  let customer: Account;
  let organizer: Account;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<Account> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    return { id: me.body.id, token: login.body.accessToken };
  }

  // Not async: the caller chains .expect() onto the Test, not a Promise of one.
  function grant(
    userId: string,
    token: string,
    body: Record<string, unknown>,
  ): request.Test {
    return request(app.getHttpServer())
      .post(`/api/v1/users/${userId}/credits`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  async function balanceOf(id: string): Promise<number | undefined> {
    const rows: { credits: number }[] = await dataSource.query(
      'SELECT credits FROM users WHERE id = $1',
      [id],
    );

    return rows[0]?.credits;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    startingCredits = app.get<ConfigType<typeof appConfig>>(
      appConfig.KEY,
    ).startingCredits;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com', 'ADMIN');
    customer = await registerAndLogin('customer@example.com');
    organizer = await registerAndLogin('organizer@example.com');

    const organization = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization.body.id}/organizers`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ userId: organizer.id })
      .expect(204);
  });

  describe('the starting balance', () => {
    it('gives a new account the configured balance in the register response', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'fresh@example.com', password: PASSWORD })
        .expect(201);

      expect(response.body.credits).toBe(startingCredits);
    });

    // The register response is built from the saved object, not a re-read, so
    // a balance left to the column DEFAULT would come back undefined here.
    it('agrees with the row in the database', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'fresh@example.com', password: PASSWORD })
        .expect(201);

      await expect(balanceOf(response.body.id)).resolves.toBe(startingCredits);
    });

    it('reports the balance on GET /auth/me', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${customer.token}`)
        .expect(200);

      expect(response.body.credits).toBe(startingCredits);
    });
  });

  describe('POST /users/:userId/credits', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/users/${customer.id}/credits`)
        .send({ amount: 50 })
        .expect(401);
    });

    it('refuses a plain customer with 403', async () => {
      await grant(customer.id, customer.token, { amount: 50 }).expect(403);
    });

    // ADMIN only: an organizer is not a customer, and still may not grant.
    it('refuses an organizer with 403', async () => {
      await grant(customer.id, organizer.token, { amount: 50 }).expect(403);
    });

    it('raises the balance and returns it', async () => {
      const response = await grant(customer.id, admin.token, {
        amount: 50,
      }).expect(201);

      expect(response.body.credits).toBe(startingCredits + 50);
      await expect(balanceOf(customer.id)).resolves.toBe(startingCredits + 50);
    });

    // Catches an UPDATE written as `credits = :amount` instead of `credits + :amount`.
    it('accumulates across grants rather than overwriting', async () => {
      await grant(customer.id, admin.token, { amount: 50 }).expect(201);

      const second = await grant(customer.id, admin.token, {
        amount: 25,
      }).expect(201);

      expect(second.body.credits).toBe(startingCredits + 75);
    });

    it('leaves every other account alone', async () => {
      await grant(customer.id, admin.token, { amount: 50 }).expect(201);

      await expect(balanceOf(organizer.id)).resolves.toBe(startingCredits);
    });

    // Admins are trusted here; recorded as a decision, not an oversight.
    it('lets an admin grant to themselves', async () => {
      const response = await grant(admin.id, admin.token, {
        amount: 10,
      }).expect(201);

      expect(response.body.credits).toBe(startingCredits + 10);
    });

    it('returns 404 for an unknown user, and writes nothing', async () => {
      await grant(UNKNOWN_ID, admin.token, { amount: 50 }).expect(404);

      await expect(balanceOf(customer.id)).resolves.toBe(startingCredits);
    });

    it('returns 400 for a malformed user id', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/users/not-a-uuid/credits')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ amount: 50 })
        .expect(400);
    });

    it.each([
      ['a zero grant', { amount: 0 }],
      ['a negative grant', { amount: -5 }],
      ['a fractional grant', { amount: 1.5 }],
      ['a grant past the overflow ceiling', { amount: 1_000_001 }],
      ['a missing amount', {}],
      ['the balance under another name', { credits: 50 }],
    ])('rejects %s with 400', async (_label, body) => {
      await grant(customer.id, admin.token, body).expect(400);

      await expect(balanceOf(customer.id)).resolves.toBe(startingCredits);
    });
  });

  // This bypasses the API entirely: the constraint, not the validation.
  describe('database constraints', () => {
    it('refuses a negative balance', async () => {
      await expect(
        dataSource.query('UPDATE users SET credits = -1 WHERE id = $1', [
          customer.id,
        ]),
      ).rejects.toThrow();
    });
  });
});
