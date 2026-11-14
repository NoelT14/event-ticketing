import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AccessTokenService } from '../src/auth/access-token.service.js';
import { DomainEvent } from '../src/outbox/domain-events.js';
import { createTestApp } from './create-test-app.js';

interface Buyer {
  id: string;
  token: string;
}

function tally(statuses: number[]): Record<number, number> {
  const counts: Record<number, number> = {};

  for (const status of statuses) {
    counts[status] = (counts[status] ?? 0) + 1;
  }

  return counts;
}

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Races at the HTTP boundary (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let tokens: AccessTokenService;
  let baseUrl: string;

  beforeAll(async () => {
    app = await createTestApp();
    // A listening server: supertest would otherwise try to listen once per request.
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    dataSource = app.get(DataSource);
    tokens = app.get(AccessTokenService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );
  });

  async function publishedTier(quantity: number, price: number): Promise<string> {
    const [organization]: { id: string }[] = await dataSource.query(
      `INSERT INTO organizations (name) VALUES ('Race Venue') RETURNING id`,
    );
    const [event]: { id: string }[] = await dataSource.query(
      `INSERT INTO events (organization_id, name, starts_at, ends_at, status)
       VALUES ($1, 'Race', now() + interval '1 day', now() + interval '2 days', 'PUBLISHED')
       RETURNING id`,
      [organization?.id],
    );
    const [tier]: { id: string }[] = await dataSource.query(
      `INSERT INTO ticket_types (event_id, name, price_credits, quantity_total, quantity_available)
       VALUES ($1, 'General', $2, $3, $3) RETURNING id`,
      [event?.id, price, quantity],
    );

    if (tier === undefined) {
      throw new Error('No ticket type was created');
    }

    return tier.id;
  }

  // Straight to the token service: these tests are about the purchase path, not login.
  async function buyers(count: number, credits: number): Promise<Buyer[]> {
    const rows: { id: string }[] = await dataSource.query(
      `INSERT INTO users (email, password_hash, credits)
       SELECT 'buyer-' || n || '@example.com', 'unused', $2
         FROM generate_series(1, $1) AS n
       RETURNING id`,
      [count, credits],
    );

    return Promise.all(
      rows.map(async ({ id }) => ({
        id,
        token: (await tokens.issue(id)).accessToken,
      })),
    );
  }

  async function reserve(buyer: Buyer, tier: string, quantity: number): Promise<string> {
    const response = await request(baseUrl)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId: tier, quantity })
      .expect(201);

    return response.body.id as string;
  }

  function post(buyer: Buyer, path: string): Promise<number> {
    return request(baseUrl)
      .post(path)
      .set('Authorization', `Bearer ${buyer.token}`)
      .then((response) => response.status);
  }

  async function scalar(sql: string, params: unknown[]): Promise<string> {
    const [row]: { value: string }[] = await dataSource.query(sql, params);

    return String(row?.value);
  }

  it('sells the last ticket once when 100 buyers ask for it at the same moment', async () => {
    const tier = await publishedTier(1, 10);
    const crowd = await buyers(100, 100);

    const statuses = await Promise.all(
      crowd.map((buyer) =>
        request(baseUrl)
          .post('/api/v1/reservations')
          .set('Authorization', `Bearer ${buyer.token}`)
          .send({ ticketTypeId: tier, quantity: 1 })
          .then((response) => response.status),
      ),
    );

    expect(tally(statuses)).toEqual({ 201: 1, 409: 99 });
    expect(
      await scalar('SELECT quantity_available AS value FROM ticket_types WHERE id = $1', [tier]),
    ).toBe('0');
    expect(await scalar('SELECT count(*) AS value FROM reservations', [])).toBe('1');
    expect(
      await scalar('SELECT count(*) AS value FROM outbox WHERE event_type = $1', [
        DomainEvent.ReservationCreated,
      ]),
    ).toBe('1');
  });

  it('charges once when one reservation is confirmed twenty times at once', async () => {
    const tier = await publishedTier(5, 30);
    // Credits for every attempt: only the row lock may stop the second charge, not the balance.
    const [buyer] = await buyers(1, 10_000);

    if (buyer === undefined) {
      throw new Error('No buyer');
    }

    const reservation = await reserve(buyer, tier, 2);

    const statuses = await Promise.all(
      Array.from({ length: 20 }, () =>
        post(buyer, `/api/v1/reservations/${reservation}/confirm`),
      ),
    );

    expect(tally(statuses)).toEqual({ 201: 1, 409: 19 });
    expect(
      await scalar('SELECT credits AS value FROM users WHERE id = $1', [buyer.id]),
    ).toBe('9940');
    expect(await scalar('SELECT count(*) AS value FROM payments', [])).toBe('1');
    expect(
      await scalar('SELECT count(*) AS value FROM outbox WHERE event_type = $1', [
        DomainEvent.PaymentCompleted,
      ]),
    ).toBe('1');
  });

  it('never lets two payments spend the same credits', async () => {
    const tier = await publishedTier(5, 60);
    const [buyer] = await buyers(1, 100);

    if (buyer === undefined) {
      throw new Error('No buyer');
    }

    const first = await reserve(buyer, tier, 1);
    const second = await reserve(buyer, tier, 1);

    const statuses = await Promise.all([
      post(buyer, `/api/v1/reservations/${first}/confirm`),
      post(buyer, `/api/v1/reservations/${second}/confirm`),
    ]);

    expect(statuses.sort()).toEqual([201, 409]);
    expect(
      await scalar('SELECT credits AS value FROM users WHERE id = $1', [buyer.id]),
    ).toBe('40');
    expect(await scalar('SELECT count(*) AS value FROM payments', [])).toBe('1');
    // The loser rolled back whole: still holding its ticket, still payable later.
    expect(
      await scalar(
        `SELECT count(*) AS value FROM reservations WHERE status = 'PENDING'`,
        [],
      ),
    ).toBe('1');
  });

  it('cancel and confirm racing on one reservation leave one consistent outcome', async () => {
    const tier = await publishedTier(30, 10);
    const [buyer] = await buyers(1, 1000);

    if (buyer === undefined) {
      throw new Error('No buyer');
    }

    // Which side wins is up to the scheduler; every round must end in one consistent state.
    for (let round = 0; round < 10; round += 1) {
      const reservation = await reserve(buyer, tier, 2);
      const available = Number(
        await scalar('SELECT quantity_available AS value FROM ticket_types WHERE id = $1', [tier]),
      );
      const credits = Number(
        await scalar('SELECT credits AS value FROM users WHERE id = $1', [buyer.id]),
      );

      const [cancelled, confirmed] = await Promise.all([
        post(buyer, `/api/v1/reservations/${reservation}/cancel`),
        post(buyer, `/api/v1/reservations/${reservation}/confirm`),
      ]);

      const status = await scalar('SELECT status AS value FROM reservations WHERE id = $1', [
        reservation,
      ]);
      const paid = await scalar(
        'SELECT count(*) AS value FROM payments WHERE reservation_id = $1',
        [reservation],
      );
      const availableAfter = Number(
        await scalar('SELECT quantity_available AS value FROM ticket_types WHERE id = $1', [tier]),
      );
      const creditsAfter = Number(
        await scalar('SELECT credits AS value FROM users WHERE id = $1', [buyer.id]),
      );

      if (status === 'CONFIRMED') {
        expect([cancelled, confirmed]).toEqual([409, 201]);
        expect(paid).toBe('1');
        expect(availableAfter).toBe(available);
        expect(creditsAfter).toBe(credits - 20);
      } else {
        expect(status).toBe('CANCELLED');
        expect([cancelled, confirmed]).toEqual([201, 409]);
        expect(paid).toBe('0');
        expect(availableAfter).toBe(available + 2);
        expect(creditsAfter).toBe(credits);
      }

    }
  });
});
