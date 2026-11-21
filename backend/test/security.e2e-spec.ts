import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AccessTokenService } from '../src/auth/access-token.service.js';
import { createTestApp } from './create-test-app.js';

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

interface Route {
  method: string;
  path: string;
}

// Anything not listed here must refuse a caller without a token.
const PUBLIC = new Set([
  'GET /api/v1/health',
  'GET /api/v1/health/live',
  'POST /api/v1/auth/register',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/password-reset',
  'POST /api/v1/auth/password-reset/confirm',
  'GET /api/v1/events',
  'GET /api/v1/events/:id',
]);

const PASSWORD = 'a-long-enough-password';

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Security (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let organizerToken: string;
  let buyerToken: string;
  let organizationId: string;
  let eventId: string;
  let tierId: string;

  function server(): ReturnType<NestExpressApplication['getHttpServer']> {
    return app.getHttpServer();
  }

  // Read from Express itself, so a route added later is covered without editing this file.
  function registeredRoutes(): Route[] {
    const express: unknown = app.getHttpAdapter().getInstance();
    const { stack } = (express as { router: { stack: RouteLayer[] } }).router;

    return stack.flatMap((layer) =>
      layer.route === undefined
        ? []
        : Object.keys(layer.route.methods).map((method) => ({
            method: method.toUpperCase(),
            path: layer.route?.path ?? '',
          })),
    );
  }

  async function insertUser(
    role: 'USER' | 'ORGANIZER',
    organization: string | null,
  ): Promise<string> {
    const [user]: { id: string }[] = await dataSource.query(
      `INSERT INTO users (email, password_hash, role, organization_id)
       VALUES ($1, 'unused', $2, $3) RETURNING id`,
      [`${randomUUID()}@example.com`, role, organization],
    );

    if (user === undefined) {
      throw new Error('No user was created');
    }

    return (await app.get(AccessTokenService).issue(user.id)).accessToken;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);

    await dataSource.query(
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    const [organization]: { id: string }[] = await dataSource.query(
      `INSERT INTO organizations (name) VALUES ('Secure Venue') RETURNING id`,
    );
    organizationId = organization?.id ?? '';

    const [event]: { id: string }[] = await dataSource.query(
      `INSERT INTO events (organization_id, name, starts_at, ends_at, status)
       VALUES ($1, 'Show', now() + interval '1 day', now() + interval '2 days', 'PUBLISHED')
       RETURNING id`,
      [organizationId],
    );
    eventId = event?.id ?? '';

    const [tier]: { id: string }[] = await dataSource.query(
      `INSERT INTO ticket_types (event_id, name, price_credits, quantity_total, quantity_available)
       VALUES ($1, 'General', 10, 5, 5) RETURNING id`,
      [eventId],
    );
    tierId = tier?.id ?? '';

    organizerToken = await insertUser('ORGANIZER', organizationId);
    buyerToken = await insertUser('USER', null);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('authentication on every route', () => {
    it('every route outside the public list refuses an anonymous caller with 401', async () => {
      const routes = registeredRoutes();
      const answered: string[] = [];

      for (const { method, path } of routes) {
        if (PUBLIC.has(`${method} ${path}`)) {
          continue;
        }

        const url = path.replace(/:\w+/g, randomUUID());
        const response = await request(server())[
          method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete'
        ](url);

        if (response.status !== 401) {
          answered.push(`${method} ${path} answered ${String(response.status)}`);
        }
      }

      expect(routes.length).toBeGreaterThan(PUBLIC.size);
      expect(answered).toEqual([]);
    });

    it('the public list names only routes that exist', () => {
      const routes = new Set(
        registeredRoutes().map(({ method, path }) => `${method} ${path}`),
      );

      expect([...PUBLIC].filter((route) => !routes.has(route))).toEqual([]);
    });
  });

  describe('mass assignment', () => {
    // A valid body plus one field only the server may set. Each must be refused, not ignored.
    const cases: [string, () => request.Test, string][] = [
      [
        'role at registration',
        () =>
          request(server())
            .post('/api/v1/auth/register')
            .send({ email: `${randomUUID()}@example.com`, password: PASSWORD, role: 'ADMIN' }),
        'role',
      ],
      [
        'credits at registration',
        () =>
          request(server())
            .post('/api/v1/auth/register')
            .send({ email: `${randomUUID()}@example.com`, password: PASSWORD, credits: 1_000_000 }),
        'credits',
      ],
      [
        'another buyer on a reservation',
        () =>
          request(server())
            .post('/api/v1/reservations')
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({ ticketTypeId: tierId, quantity: 1, userId: randomUUID() }),
        'userId',
      ],
      [
        'a status on a reservation',
        () =>
          request(server())
            .post('/api/v1/reservations')
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({ ticketTypeId: tierId, quantity: 1, status: 'CONFIRMED' }),
        'status',
      ],
      [
        'another organization on a new event',
        () =>
          request(server())
            .post(`/api/v1/organizations/${organizationId}/events`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({
              name: 'Gala',
              startsAt: new Date(Date.now() + 86_400_000).toISOString(),
              endsAt: new Date(Date.now() + 172_800_000).toISOString(),
              organizationId: randomUUID(),
            }),
        'organizationId',
      ],
      [
        'publishing through an edit',
        () =>
          request(server())
            .patch(`/api/v1/events/${eventId}`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({ name: 'Renamed', status: 'PUBLISHED' }),
        'status',
      ],
      [
        'inventory on a new tier',
        () =>
          request(server())
            .post(`/api/v1/events/${eventId}/ticket-types`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({ name: 'VIP', priceCredits: 50, quantityTotal: 5, quantityAvailable: 500 }),
        'quantityAvailable',
      ],
      [
        'inventory on a tier edit',
        () =>
          request(server())
            .patch(`/api/v1/ticket-types/${tierId}`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({ name: 'General', quantityAvailable: 500 }),
        'quantityAvailable',
      ],
    ];

    it.each(cases)('refuses %s with 400', async (_label, send, field) => {
      const response = await send().expect(400);

      expect(response.body.details).toContainEqual(
        expect.objectContaining({ field }),
      );
    });

    it('wrote nothing while refusing', async () => {
      const [counts]: { reservations: string; tiers: string; available: number }[] =
        await dataSource.query(
          `SELECT (SELECT count(*) FROM reservations) AS reservations,
                  (SELECT count(*) FROM ticket_types) AS tiers,
                  (SELECT quantity_available FROM ticket_types WHERE id = $1) AS available`,
          [tierId],
        );

      expect(counts).toEqual({ reservations: '0', tiers: '1', available: 5 });
    });
  });

  describe('prototype pollution', () => {
    afterEach(() => {
      // Belt and braces: never let one leak into the rest of the run.
      delete (Object.prototype as Record<string, unknown>).role;
    });

    it.each([
      ['__proto__', '{"__proto__": {"role": "ADMIN"}}'],
      ['constructor.prototype', '{"constructor": {"prototype": {"role": "ADMIN"}}}'],
    ])('a %s key in a body changes neither the account nor any object', async (_label, extra) => {
      const email = `${randomUUID()}@example.com`;
      const body = `{"email": "${email}", "password": "${PASSWORD}", ${extra.slice(1, -1)}}`;

      // class-transformer skips these two keys outright, so the whitelist never sees them.
      await request(server())
        .post('/api/v1/auth/register')
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(201);

      expect(({} as Record<string, unknown>).role).toBeUndefined();

      const rows: { role: string }[] = await dataSource.query(
        'SELECT role FROM users WHERE email = $1',
        [email],
      );
      expect(rows).toEqual([{ role: 'USER' }]);
    });

    it('a __proto__ key in a query string changes no object', async () => {
      await request(server()).get('/api/v1/events?__proto__[role]=ADMIN&limit=5');

      expect(({} as Record<string, unknown>).role).toBeUndefined();
    });
  });

  it('stores SQL in a name as text, because every query is parameterized', async () => {
    const name = "Robert'); DROP TABLE events;";

    const created = await request(server())
      .post(`/api/v1/organizations/${organizationId}/events`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .send({
        name,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 172_800_000).toISOString(),
      })
      .expect(201);

    const rows: { name: string }[] = await dataSource.query(
      'SELECT name FROM events WHERE id = $1',
      [created.body.id],
    );

    expect(rows).toEqual([{ name }]);
  });
});
