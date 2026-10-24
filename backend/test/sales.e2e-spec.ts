import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
import {
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from '../src/reservation/reservation-queue.js';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface Account {
  id: string;
  token: string;
}

interface SalesBody {
  eventId: string;
  ticketTypes: {
    ticketTypeId: string;
    name: string;
    ticketsSold: number;
    creditsEarned: number;
  }[];
}

describe('Event sales (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let relay: OutboxRelay;
  let expiryQueue: Queue;

  let admin: Account;
  let organizer: Account;
  let rival: Account;
  let buyer: Account;

  let organization: string;
  let event: string;
  let general: string;

  async function registerAndLogin(email: string): Promise<Account> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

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

  async function createOrganization(name: string): Promise<string> {
    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name })
      .expect(201);

    return created.body.id;
  }

  // Role and organization are read per request, so the token stays valid.
  async function makeOrganizer(account: Account, orgId: string): Promise<void> {
    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${orgId}/organizers`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ userId: account.id })
      .expect(204);
  }

  async function createEvent(token: string): Promise<string> {
    const created = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Alpha Live', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    return created.body.id;
  }

  async function addTier(
    eventId: string,
    name: string,
    priceCredits: number,
  ): Promise<string> {
    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/ticket-types`)
      .set('Authorization', `Bearer ${organizer.token}`)
      .send({ name, priceCredits, quantityTotal: 100 })
      .expect(201);

    return created.body.id;
  }

  async function reserve(tierId: string, quantity: number): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId: tierId, quantity })
      .expect(201);

    return response.body.id;
  }

  function sales(eventId: string, token: string): request.Test {
    return request(app.getHttpServer())
      .get(`/api/v1/events/${eventId}/sales`)
      .set('Authorization', `Bearer ${token}`);
  }

  async function waitUntil(
    check: () => Promise<boolean>,
    timeoutMs = 20000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await check()) {
        return true;
      }

      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    return false;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    relay = app.get(OutboxRelay);
    expiryQueue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));

    // A dev boot's relay or sweep would race this suite's own calls.
    await app
      .get<Queue>(getQueueToken(OUTBOX_QUEUE))
      .removeJobScheduler(PUBLISH_OUTBOX);
    await expiryQueue.removeJobScheduler(SWEEP_EXPIRED);
  });

  beforeEach(async () => {
    await expiryQueue.drain(true);
    await dataSource.query(
      'TRUNCATE TABLE outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com');
    await dataSource.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [
      admin.id,
    ]);

    organizer = await registerAndLogin('organizer@example.com');
    rival = await registerAndLogin('rival@example.com');
    buyer = await registerAndLogin('buyer@example.com');

    organization = await createOrganization('Alpha');
    await makeOrganizer(organizer, organization);
    await makeOrganizer(rival, await createOrganization('Beta'));

    event = await createEvent(organizer.token);
    general = await addTier(event, 'General', 25);
    await addTier(event, 'VIP', 60);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event}/publish`)
      .set('Authorization', `Bearer ${organizer.token}`)
      .expect(201);
  });

  afterAll(async () => {
    await expiryQueue.drain(true);
    await app.close();
  });

  it('lists every ticket type of the event, at zero before any sale', async () => {
    const response = await sales(event, organizer.token).expect(200);
    const body = response.body as SalesBody;

    expect(body.eventId).toBe(event);
    expect(
      body.ticketTypes.map(({ name, ticketsSold, creditsEarned }) => ({
        name,
        ticketsSold,
        creditsEarned,
      })),
    ).toEqual([
      { name: 'General', ticketsSold: 0, creditsEarned: 0 },
      { name: 'VIP', ticketsSold: 0, creditsEarned: 0 },
    ]);
  });

  it('counts a confirmed payment once it has come through Kafka, and no pending hold', async () => {
    const paid = await reserve(general, 2);

    await request(app.getHttpServer())
      .post(`/api/v1/reservations/${paid}/confirm`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(201);

    // Held, never paid: not a sale.
    await reserve(general, 1);

    await relay.publishBatch();

    const counted = await waitUntil(async () => {
      const body = (await sales(event, organizer.token)).body as SalesBody;

      return body.ticketTypes[0]?.ticketsSold === 2;
    });

    expect(counted).toBe(true);

    const body = (await sales(event, organizer.token).expect(200))
      .body as SalesBody;

    expect(body.ticketTypes[0]).toEqual({
      ticketTypeId: general,
      name: 'General',
      ticketsSold: 2,
      creditsEarned: 50,
    });
    expect(body.ticketTypes[1]).toMatchObject({
      ticketsSold: 0,
      creditsEarned: 0,
    });
  }, 30000);

  it("lets an admin read any organization's event", async () => {
    await sales(event, admin.token).expect(200);
  });

  it("answers 404 for another organization's event, as for a missing one", async () => {
    const foreign = await sales(event, rival.token).expect(404);
    const missing = await sales(randomUUID(), organizer.token).expect(404);

    expect(foreign.body.message).toBe(missing.body.message);
  });

  it('answers 403 for a buyer', async () => {
    await sales(event, buyer.token).expect(403);
  });

  it('answers 401 without a token', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/events/${event}/sales`)
      .expect(401);
  });

  it('rejects a malformed id', async () => {
    await sales('not-a-uuid', organizer.token).expect(400);
  });

  it('shows an event with no ticket types as an empty list', async () => {
    const draft = await createEvent(organizer.token);

    const response = await sales(draft, organizer.token).expect(200);

    expect(response.body).toEqual({ eventId: draft, ticketTypes: [] });
  });
});
