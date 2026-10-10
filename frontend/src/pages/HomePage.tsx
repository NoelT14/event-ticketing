import { Link } from 'react-router';
import { listPublishedEvents } from '../api/events';
import type { EventResponse } from '../api/types';
import { DateTile, EventCover } from '../components/EventVisuals';
import { ErrorMessage } from '../components/Feedback';
import { Icon } from '../components/Icon';
import { EmptyState, PageTitle } from '../components/Page';
import { Pagination } from '../components/Pagination';
import { EventGridSkeleton } from '../components/Skeleton';
import { formatWhen } from '../format';
import { useAsync } from '../hooks/useAsync';
import { PAGE_SIZE, useOffset } from '../hooks/useOffset';

export function HomePage() {
  const offset = useOffset();
  const events = useAsync(`events:${String(offset)}`, (signal) => listPublishedEvents({ limit: PAGE_SIZE, offset }, signal));

  return (
    <>
      <PageTitle title="Events" />
      <section className="hero">
        <span className="hero-eyebrow">
          <Icon name="sparkles" size={14} />
          {events.data === null ? 'On sale now' : `${String(events.data.total)} on sale now`}
        </span>
        <h1>Upcoming events</h1>
        <p>Pick an event, hold your tickets in seconds, and pay with credits before the hold runs out.</p>
        <span className="hero-mark">
          <Icon name="ticket" size={150} />
        </span>
      </section>

      {events.error !== null && <ErrorMessage error={events.error} onRetry={events.reload} />}
      {events.data === null && events.error === null && <EventGridSkeleton />}

      {events.data !== null && events.data.items.length === 0 && (
        <EmptyState icon="calendar" title={offset === 0 ? 'No events on sale yet' : 'Nothing on this page'}>
          {offset === 0 ? 'Check back soon. Published events appear here.' : 'Go back to the first page.'}
        </EmptyState>
      )}

      {events.data !== null && events.data.items.length > 0 && (
        <>
          <ul className="event-grid">
            {events.data.items.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </ul>
          <Pagination offset={offset} limit={events.data.limit} total={events.data.total} />
        </>
      )}
    </>
  );
}

function EventCard({ event }: { event: EventResponse }) {
  return (
    <li className="event-card">
      <EventCover id={event.id} />
      <DateTile iso={event.startsAt} />
      <div className="event-card-body">
        <h2>
          <Link to={`/events/${event.id}`}>{event.name}</Link>
        </h2>
        <p className="event-meta">
          <Icon name="clock" size={15} />
          {formatWhen(event.startsAt)}
        </p>
        <span className="event-card-footer" aria-hidden="true">
          View tickets
          <Icon name="arrowRight" size={15} />
        </span>
      </div>
    </li>
  );
}
