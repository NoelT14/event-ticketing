# Pamja e shitjeve për organizatorin (pas Fazës 8)

Kodi i çdo fajli, siç është në burim (2026-10-24). Lexon modelin `ticket_type_sales` që Faza 8 e mbush nga Kafka.

## 1. `backend/src/sales/dto/event-sales-response.dto.ts`

```ts
export interface TicketTypeSalesResponse {
  ticketTypeId: string;
  name: string;
  ticketsSold: number;
  creditsEarned: number;
}

export interface EventSalesResponse {
  eventId: string;
  ticketTypes: TicketTypeSalesResponse[];
}
```

## 2. `backend/src/sales/event-sales.service.ts`

```ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { Role } from '../users/role.js';
import type {
  EventSalesResponse,
  TicketTypeSalesResponse,
} from './dto/event-sales-response.dto.js';

const EVENT_NOT_FOUND = 'Event not found';

interface SalesRow {
  ticket_type_id: string | null;
  name: string | null;
  tickets_sold: number;
  credits_earned: number;
}

@Injectable()
export class EventSalesService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async forCaller(
    eventId: string,
    caller: AuthenticatedUser,
  ): Promise<EventSalesResponse> {
    // Raw SQL: a scoped three-way left join with defaults reads more plainly than the builder.
    // A flag, not a null wildcard: a caller with no organization then matches nothing.
    const rows: SalesRow[] = await this.dataSource.query(
      `SELECT t.id AS ticket_type_id, t.name,
              COALESCE(s.tickets_sold, 0) AS tickets_sold,
              COALESCE(s.credits_earned, 0) AS credits_earned
         FROM events e
         LEFT JOIN ticket_types t ON t.event_id = e.id
         LEFT JOIN ticket_type_sales s ON s.ticket_type_id = t.id
        WHERE e.id = $1 AND ($2::boolean OR e.organization_id = $3)
        ORDER BY t.price_credits, t.name`,
      [eventId, caller.role === Role.Admin, caller.organizationId],
    );

    // No row at all: the event does not exist, or it is not the caller's.
    if (rows.length === 0) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }

    return {
      eventId,
      ticketTypes: rows.flatMap((row): TicketTypeSalesResponse[] =>
        row.ticket_type_id === null || row.name === null
          ? []
          : [
              {
                ticketTypeId: row.ticket_type_id,
                name: row.name,
                ticketsSold: row.tickets_sold,
                creditsEarned: row.credits_earned,
              },
            ],
      ),
    };
  }
}
```

## 3. `backend/src/sales/event-sales.controller.ts`

```ts
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Role } from '../users/role.js';
import type { EventSalesResponse } from './dto/event-sales-response.dto.js';
import { EventSalesService } from './event-sales.service.js';

@Controller('events/:eventId/sales')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventSalesController {
  constructor(private readonly eventSalesService: EventSalesService) {}

  // From the Kafka-fed read model: a payment shows up seconds later, not at once.
  @Get()
  @Roles(Role.Organizer, Role.Admin)
  async show(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() caller: AuthenticatedUser,
  ): Promise<EventSalesResponse> {
    return this.eventSalesService.forCaller(eventId, caller);
  }
}
```

## 4. `backend/src/sales/sales.module.ts`

```ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { EventSalesController } from './event-sales.controller.js';
import { EventSalesService } from './event-sales.service.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';
import { TicketSalesProjector } from './ticket-sales.projector.js';

// A read model fed from Kafka, read by organizers. AuthModule because @UseGuards builds the guards here.
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketTypeSales, InboxEntry, Reservation]),
    KafkaModule,
    AuthModule,
  ],
  controllers: [EventSalesController],
  providers: [TicketSalesProjector, EventSalesService],
})
export class SalesModule {}
```

## 5. `backend/test/sales.e2e-spec.ts`

```ts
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
```

## 6. `frontend/src/api/types.ts`

```ts
export type Role = 'USER' | 'ORGANIZER' | 'ADMIN';

export interface UserResponse {
  id: string;
  email: string;
  role: Role;
  organizationId: string | null;
  credits: number;
}

export interface AccessTokenResponse {
  accessToken: string;
  expiresIn: number;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export type EventStatus = 'DRAFT' | 'PUBLISHED';

export interface EventResponse {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  status: EventStatus;
}

export interface TicketTypeResponse {
  id: string;
  eventId: string;
  name: string;
  priceCredits: number;
  quantityTotal: number;
  quantityAvailable: number;
}

export interface EventDetailsResponse extends EventResponse {
  ticketTypes: TicketTypeResponse[];
}

export interface TicketTypeSalesResponse {
  ticketTypeId: string;
  name: string;
  ticketsSold: number;
  creditsEarned: number;
}

export interface EventSalesResponse {
  eventId: string;
  ticketTypes: TicketTypeSalesResponse[];
}

export type ReservationStatus = 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';

export interface ReservationResponse {
  id: string;
  userId: string;
  ticketTypeId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string;
  createdAt: string;
}

export interface PaymentResponse {
  id: string;
  reservationId: string;
  userId: string;
  amountCredits: number;
  createdAt: string;
}

export interface ConfirmationResponse {
  reservation: ReservationResponse;
  payment: PaymentResponse;
}

export interface OrganizationResponse {
  id: string;
  name: string;
}
```

## 7. `frontend/src/api/events.ts`

```ts
import { apiGet, apiPatch, apiPost } from './client';
import type { EventDetailsResponse, EventResponse, EventSalesResponse, Paginated, TicketTypeResponse } from './types';

export interface PageQuery {
  limit: number;
  offset: number;
}

export function pageQuery({ limit, offset }: PageQuery): string {
  return `?limit=${String(limit)}&offset=${String(offset)}`;
}

export function listPublishedEvents(page: PageQuery, signal?: AbortSignal): Promise<Paginated<EventResponse>> {
  return apiGet(`/events${pageQuery(page)}`, { signal });
}

export function getPublishedEvent(id: string, signal?: AbortSignal): Promise<EventDetailsResponse> {
  return apiGet(`/events/${encodeURIComponent(id)}`, { signal });
}

export function listOrganizationEvents(
  organizationId: string,
  page: PageQuery,
  signal?: AbortSignal,
): Promise<Paginated<EventResponse>> {
  return apiGet(`/organizations/${encodeURIComponent(organizationId)}/events${pageQuery(page)}`, { signal });
}

export interface EventInput {
  name: string;
  description?: string;
  startsAt: string;
  endsAt: string;
}

export function createEvent(organizationId: string, input: EventInput): Promise<EventResponse> {
  return apiPost(`/organizations/${encodeURIComponent(organizationId)}/events`, { body: input });
}

export function updateEvent(id: string, input: Partial<EventInput>): Promise<EventResponse> {
  return apiPatch(`/events/${encodeURIComponent(id)}`, { body: input });
}

export function publishEvent(id: string): Promise<EventResponse> {
  return apiPost(`/events/${encodeURIComponent(id)}/publish`);
}

export interface TicketTypeInput {
  name: string;
  priceCredits: number;
  quantityTotal: number;
}

export function createTicketType(eventId: string, input: TicketTypeInput): Promise<TicketTypeResponse> {
  return apiPost(`/events/${encodeURIComponent(eventId)}/ticket-types`, { body: input });
}

export function updateTicketType(id: string, input: Partial<TicketTypeInput>): Promise<TicketTypeResponse> {
  return apiPatch(`/ticket-types/${encodeURIComponent(id)}`, { body: input });
}

export function getEventSales(eventId: string, signal?: AbortSignal): Promise<EventSalesResponse> {
  return apiGet(`/events/${encodeURIComponent(eventId)}/sales`, { signal });
}
```

## 8. `frontend/src/venue/SalesSection.tsx`

```tsx
import { getEventSales } from '../api/events';
import { ErrorMessage } from '../components/Feedback';
import { Icon, Spinner } from '../components/Icon';
import { useAsync } from '../hooks/useAsync';

export function SalesSection({ eventId }: { eventId: string }) {
  const sales = useAsync(`event-sales:${eventId}`, (signal) => getEventSales(eventId, signal));
  const tiers = sales.data?.ticketTypes ?? [];
  const sold = tiers.reduce((sum, tier) => sum + tier.ticketsSold, 0);
  const earned = tiers.reduce((sum, tier) => sum + tier.creditsEarned, 0);

  return (
    <section>
      <div className="section-title">
        <h2>Sales</h2>
        <button type="button" className="btn btn-sm" disabled={sales.loading} onClick={sales.reload}>
          {sales.loading && <Spinner />}
          Refresh
        </button>
      </div>

      {sales.error !== null && <ErrorMessage error={sales.error} onRetry={sales.reload} />}

      {sales.data !== null && (
        <>
          <div className="stat-grid">
            <div className="card stat">
              <span className="icon-tile">
                <Icon name="ticket" size={20} />
              </span>
              <div className="stat-body">
                <span className="stat-label">Tickets sold</span>
                <span className="stat-value" data-testid="tickets-sold">
                  {sold.toLocaleString()}
                </span>
                {/* The read model is fed through Kafka, so it trails a payment by a moment. */}
                <span className="stat-hint">From completed payments. A new sale shows within a few seconds.</span>
              </div>
            </div>
            <div className="card stat">
              <span className="icon-tile">
                <Icon name="coins" size={20} />
              </span>
              <div className="stat-body">
                <span className="stat-label">Credits earned</span>
                <span className="stat-value" data-testid="credits-earned">
                  {earned.toLocaleString()} <small>credits</small>
                </span>
                <span className="stat-hint">Holds count only once they are paid.</span>
              </div>
            </div>
          </div>

          <ul className="tier-admin-grid">
            {tiers.map((tier) => (
              <li key={tier.ticketTypeId} className="card tier-admin">
                <div className="tier-head">
                  <h3>{tier.name}</h3>
                  <span className="price">
                    <strong>{tier.ticketsSold.toLocaleString()}</strong>
                    <span>sold</span>
                  </span>
                </div>
                <p className="muted tabular">{tier.creditsEarned.toLocaleString()} credits earned</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
```

## 9. `frontend/src/pages/VenueEventPage.tsx`

```tsx
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { describeError } from '../api/errors';
import { createTicketType, getPublishedEvent, publishEvent, updateEvent, updateTicketType } from '../api/events';
import { rememberTicketTypes } from '../api/ticket-labels';
import type { EventResponse, TicketTypeResponse } from '../api/types';
import { AvailabilityMeter, DateTile, EventStatusBadge } from '../components/EventVisuals';
import { Alert, ErrorMessage, OutcomeMessage, type Outcome } from '../components/Feedback';
import { Icon, Spinner } from '../components/Icon';
import { BackLink, PageTitle } from '../components/Page';
import { DetailSkeleton } from '../components/Skeleton';
import { formatRange } from '../format';
import { useAction } from '../hooks/useAction';
import { useAsync } from '../hooks/useAsync';
import { EventForm } from '../venue/EventForm';
import { SalesSection } from '../venue/SalesSection';
import { TicketTypeForm } from '../venue/TicketTypeForm';
import { useVenueOrganization } from '../venue/useVenueOrganization';
import { draftTicketTypesFor, findOrganizationEvent, rememberDraftTicketType } from '../venue/venue-data';
import { NotFoundPage } from './NotFoundPage';

interface Loaded {
  event: EventResponse;
  ticketTypes: TicketTypeResponse[];
}

async function loadEvent(organizationId: string, eventId: string, signal: AbortSignal): Promise<Loaded | null> {
  const event = await findOrganizationEvent(organizationId, eventId, signal);

  if (event === null) {
    return null;
  }

  if (event.status === 'DRAFT') {
    return { event, ticketTypes: draftTicketTypesFor(event.id) };
  }

  const details = await getPublishedEvent(event.id, signal);
  rememberTicketTypes(details, details.ticketTypes);

  return { event, ticketTypes: details.ticketTypes };
}

export function VenueEventPage() {
  const { id = '' } = useParams();
  const { organizationId, query } = useVenueOrganization();
  const loaded = useAsync(`venue-event:${organizationId ?? ''}:${id}`, (signal) =>
    organizationId === null ? Promise.resolve(null) : loadEvent(organizationId, id, signal),
  );
  const [editing, setEditing] = useState(false);
  const [publishOutcome, setPublishOutcome] = useState<Outcome>(null);
  const publishing = useAction();

  if (organizationId === null || (loaded.data === null && !loaded.loading && loaded.error === null)) {
    return <NotFoundPage />;
  }

  if (loaded.error !== null) {
    return <ErrorMessage error={loaded.error} onRetry={loaded.reload} />;
  }

  if (loaded.data === null) {
    return <DetailSkeleton />;
  }

  const { event, ticketTypes } = loaded.data;
  const isDraft = event.status === 'DRAFT';

  async function publish() {
    setPublishOutcome(null);

    await publishing.run(async () => {
      try {
        await publishEvent(event.id);
        setPublishOutcome({ kind: 'ok', text: 'Published. It is now on the public event list.' });
      } catch (caught: unknown) {
        setPublishOutcome({ kind: 'bad', text: describeError(caught) });
      } finally {
        loaded.reload();
      }
    });
  }

  return (
    <>
      <PageTitle title={event.name} />
      <BackLink to={`/venue${query}`}>Venue</BackLink>

      <header className="venue-heading" style={{ marginBottom: '1.5rem' }}>
        <DateTile iso={event.startsAt} />
        <div className="venue-heading-text">
          <div className="title-row">
            <h1>{event.name}</h1>
            <EventStatusBadge status={event.status} />
          </div>
          <p className="muted">{formatRange(event.startsAt, event.endsAt)}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => setEditing((current) => !current)}>
            <Icon name={editing ? 'x' : 'pencil'} size={16} />
            {editing ? 'Close editor' : 'Edit details'}
          </button>
          {isDraft ? (
            <button type="button" className="btn btn-primary" disabled={publishing.busy} onClick={() => void publish()}>
              {publishing.busy ? <Spinner /> : <Icon name="upload" size={16} />}
              {publishing.busy ? 'Publishing…' : 'Publish'}
            </button>
          ) : (
            <Link to={`/events/${event.id}`} className="btn">
              <Icon name="externalLink" size={16} />
              View public page
            </Link>
          )}
        </div>
      </header>

      <div className="stack-lg">
        {(publishOutcome !== null || isDraft) && (
          <div className="stack">
            <OutcomeMessage outcome={publishOutcome} />
            {isDraft && (
              <Alert tone="info">
                <p>
                  <strong>This event is a draft</strong> and only your organization can see it. Publishing is one
                  way: a published event cannot go back to draft.
                </p>
              </Alert>
            )}
          </div>
        )}

        {editing && (
          <section className="card">
            <div className="card-head">
              <span className="icon-tile">
                <Icon name="pencil" size={19} />
              </span>
              <div>
                <h2>Edit details</h2>
                <p>Changes apply immediately, including to a published event.</p>
              </div>
            </div>
            <EventForm
              key={`${event.id}-${event.name}-${event.startsAt}-${event.endsAt}`}
              initial={event}
              submitLabel="Save changes"
              onCancel={() => setEditing(false)}
              onSubmit={async (input) => {
                await updateEvent(event.id, input);
                loaded.reload();

                return 'Saved.';
              }}
            />
          </section>
        )}

        {event.description !== null && event.description !== '' && !editing && (
          <section className="card">
            <h2>About</h2>
            <p className="description" style={{ marginTop: '0.5rem' }}>
              {event.description}
            </p>
          </section>
        )}

        {!isDraft && <SalesSection eventId={event.id} />}

        <section>
          <div className="section-title">
            <h2>Ticket types</h2>
            <span className="muted tabular" style={{ fontSize: '0.85rem' }}>
              {ticketTypes.length} shown
            </span>
          </div>
          {isDraft && (
            <div style={{ marginBottom: '1rem' }}>
              <Alert tone="warning">
                <p>
                  The API cannot list a draft&rsquo;s ticket types, so only the ones added or edited in this tab
                  appear here. All of them show once the event is published.
                </p>
              </Alert>
            </div>
          )}
          <ul className="tier-admin-grid">
            {ticketTypes.map((ticketType) => (
              <li key={ticketType.id} className="card tier-admin">
                <div className="tier-head">
                  <h3>{ticketType.name}</h3>
                  <span className="price">
                    <strong>{ticketType.priceCredits.toLocaleString()}</strong>
                    <span>credits</span>
                  </span>
                </div>
                <AvailabilityMeter available={ticketType.quantityAvailable} total={ticketType.quantityTotal} />
                <details className="disclosure">
                  <summary className="btn btn-sm">
                    <Icon name="pencil" size={14} />
                    Edit tier
                  </summary>
                  <TicketTypeForm
                    initial={ticketType}
                    submitLabel="Save tier"
                    onSubmit={async (input) => {
                      const updated = await updateTicketType(ticketType.id, input);
                      rememberDraftTicketType(updated);
                      loaded.reload();

                      return 'Saved.';
                    }}
                  />
                </details>
              </li>
            ))}

            <li className="card tier-admin">
              <div className="card-head" style={{ marginBottom: '0.25rem' }}>
                <span className="icon-tile">
                  <Icon name="plus" size={19} />
                </span>
                <div>
                  <h3>Add a ticket type</h3>
                  <p>Each tier has its own price and capacity.</p>
                </div>
              </div>
              <TicketTypeForm
                submitLabel="Add tier"
                onSubmit={async (input) => {
                  const created = await createTicketType(event.id, input);
                  rememberDraftTicketType(created);
                  loaded.reload();

                  return `Added ${created.name}.`;
                }}
              />
            </li>
          </ul>
        </section>
      </div>
    </>
  );
}
```

## Shënime

- **Kërkesa e pronarit (2026-10-24):** një pamje shitjesh, sepse askush nuk e lexonte `ticket_type_sales`. Zgjedhjet më poshtë ndjekin rregullat ekzistuese; ndryshoji nëse duhet ndryshe.
- **Rruga:** `GET /events/:eventId/sales`, për `ORGANIZER` dhe `ADMIN`, si rrugët e tjera të vendit. Kthen për çdo lloj bilete `ticketsSold` dhe `creditsEarned`; totalet i mbledh frontend-i.
- **Pronësia brenda pyetjes:** `WHERE e.id = $1 AND ($2::boolean OR e.organization_id = $3)`. Një ngjarje e një organizate tjetër dhe një ngjarje që nuk ekziston japin të njëjtin 404. Me një flamur `isAdmin`, jo me `null` si kartë e egër: një thirrës pa organizatë nuk përputhet me asgjë, në vend që të shohë gjithçka.
- **SQL e shkruar me dorë:** një bashkim i majtë me tri tabela, me `COALESCE` për llojet pa shitje, lexohet më qartë se me builder-in. `LEFT JOIN` mbi `ticket_types` e dallon një ngjarje pa lloje bilete (listë bosh) nga një ngjarje që mungon (asnjë rresht, 404).
- **Konsistencë e vonuar:** numrat vijnë nga modeli i lexuar që ushqehet nga relay-i (çdo sekondë) dhe konsumatori i Kafkës, prandaj një pagesë shfaqet pas pak sekondash. Faqja ka butonin `Refresh` dhe e thotë këtë. Rezervimet në pritje nuk numërohen, sepse modeli numëron vetëm pagesat.
- **Pa cache:** përgjigjja varet nga kush pyet (organizata), dhe Faza 5 e cache-on vetëm atë që është e njëjtë për të gjithë.
- **Frontend-i:** seksioni Sales shfaqet vetëm për ngjarjet e publikuara te faqja e ngjarjes së vendit, me stilet ekzistuese `stat-grid` dhe `tier-admin`, pa CSS të ri.
- **Provuar:** 8 teste e2e (`backend/test/sales.e2e-spec.ts`), përfshirë një pagesë të vërtetë nga relay-i dhe Kafka; secili nga katër testet kryesore u pa duke dështuar kundër një prishjeje: pa kufizimin e organizatës, `JOIN` në vend të `LEFT JOIN` mbi shitjet, `JOIN` mbi llojet e biletave, pa `@Roles`. Në shfletues: `frontend/e2e/sales.spec.ts`, i parë duke dështuar kur totali mblidhte fushën e gabuar.
- **Ende e hapur:** pa ndarje sipas ditës ose blerësit; asnjë njoftim i drejtpërdrejtë kur shitet diçka; një ngjarje draft nuk e shfaq seksionin, sepse nuk mund të shesë.
