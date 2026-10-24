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
