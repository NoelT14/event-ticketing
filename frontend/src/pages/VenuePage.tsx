import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { isStatus } from '../api/errors';
import { createEvent, listOrganizationEvents } from '../api/events';
import { getOrganization } from '../api/organizations';
import type { EventResponse } from '../api/types';
import { DateTile, EventStatusBadge } from '../components/EventVisuals';
import { ErrorMessage } from '../components/Feedback';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { CopyButton, EmptyState, PageHeader, PageTitle } from '../components/Page';
import { Pagination } from '../components/Pagination';
import { ListSkeleton } from '../components/Skeleton';
import { formatRange } from '../format';
import { useAsync } from '../hooks/useAsync';
import { PAGE_SIZE, useOffset } from '../hooks/useOffset';
import { EventForm } from '../venue/EventForm';
import { useVenueOrganization } from '../venue/useVenueOrganization';
import { NotFoundPage } from './NotFoundPage';

export function VenuePage() {
  const { organizationId } = useVenueOrganization();

  if (organizationId === null) {
    return <ChooseOrganization />;
  }

  return <Venue organizationId={organizationId} />;
}

/** Admins belong to no organization, so they say which one to act on. */
function ChooseOrganization() {
  const navigate = useNavigate();
  const [value, setValue] = useState('');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void navigate(`/venue?org=${encodeURIComponent(value.trim())}`);
  }

  return (
    <>
      <PageTitle title="Venue" />
      <PageHeader
        eyebrow="Venue"
        title="Choose an organization"
        subtitle="Admins can manage any organization's events. Paste its id, or create one on the Admin page."
      />
      <section className="card" style={{ maxWidth: '36rem' }}>
        <form className="inline-form" onSubmit={handleSubmit}>
          <Field label="Organization id" required value={value} onChange={(event) => setValue(event.target.value)} />
          <button type="submit" className="btn btn-primary">
            Open
            <Icon name="arrowRight" size={16} />
          </button>
        </form>
      </section>
    </>
  );
}

function Venue({ organizationId }: { organizationId: string }) {
  const navigate = useNavigate();
  const { query } = useVenueOrganization();
  const offset = useOffset();
  const organization = useAsync(`organization:${organizationId}`, (signal) => getOrganization(organizationId, signal));
  const events = useAsync(`organization-events:${organizationId}:${String(offset)}`, (signal) =>
    listOrganizationEvents(organizationId, { limit: PAGE_SIZE, offset }, signal),
  );
  const [creating, setCreating] = useState(false);

  // 400 is a malformed id; to the user it is the same as an organization they cannot see.
  if (isStatus(organization.error, 404, 400)) {
    return <NotFoundPage />;
  }

  const name = organization.data?.name ?? 'Venue';

  return (
    <>
      <PageTitle title={name} />
      <PageHeader
        eyebrow="Venue"
        title={name}
        subtitle={
          <span className="org-id">
            Organization <code>{organizationId}</code>
            <CopyButton value={organizationId} />
          </span>
        }
        actions={
          !creating && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} />
              New event
            </button>
          )
        }
      />

      {creating && (
        <section className="card create-panel">
          <div className="card-head">
            <span className="icon-tile">
              <Icon name="calendar" size={20} />
            </span>
            <div>
              <h2>New event</h2>
              <p>It starts as a draft. Add ticket types, then publish it to put it on sale.</p>
            </div>
          </div>
          <EventForm
            submitLabel="Create draft"
            onCancel={() => setCreating(false)}
            onSubmit={async (input) => {
              const created = await createEvent(organizationId, input);
              await navigate(`/venue/events/${created.id}${query}`);

              return 'Created.';
            }}
          />
        </section>
      )}

      <div className="section-title">
        <h2>Events</h2>
        {events.data !== null && (
          <span className="muted tabular" style={{ fontSize: '0.85rem' }}>
            {events.data.total} total, drafts included
          </span>
        )}
      </div>

      {events.error !== null && <ErrorMessage error={events.error} onRetry={events.reload} />}
      {events.data === null && events.error === null && <ListSkeleton rows={3} label="events" />}
      {events.data !== null && events.data.items.length === 0 && (
        <EmptyState
          icon="calendar"
          title="No events yet"
          action={
            !creating && (
              <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
                <Icon name="plus" size={16} />
                Create your first event
              </button>
            )
          }
        >
          Create a draft, add its ticket types, and publish it when it is ready.
        </EmptyState>
      )}

      {events.data !== null && events.data.items.length > 0 && (
        <>
          <ul className="event-rows">
            {events.data.items.map((event) => (
              <EventRow key={event.id} event={event} query={query} />
            ))}
          </ul>
          <Pagination offset={offset} limit={events.data.limit} total={events.data.total} />
        </>
      )}
    </>
  );
}

function EventRow({ event, query }: { event: EventResponse; query: string }) {
  return (
    <li className="event-row">
      <DateTile iso={event.startsAt} size="sm" />
      <div className="event-row-main">
        <Link to={`/venue/events/${event.id}${query}`}>{event.name}</Link>
        <span>{formatRange(event.startsAt, event.endsAt)}</span>
      </div>
      <EventStatusBadge status={event.status} />
      <Icon name="chevronRight" size={18} />
    </li>
  );
}
