import { useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { describeError, fieldErrors, isStatus } from '../api/errors';
import { getPublishedEvent } from '../api/events';
import { createReservation } from '../api/reservations';
import { rememberTicketTypes } from '../api/ticket-labels';
import type { TicketTypeResponse } from '../api/types';
import { useAuth } from '../auth/useAuth';
import { AvailabilityMeter, DateTile, EventCover } from '../components/EventVisuals';
import { ErrorMessage, OutcomeMessage, type Outcome } from '../components/Feedback';
import { FieldError } from '../components/Field';
import { Icon, Spinner } from '../components/Icon';
import { BackLink, PageTitle, StatusPage } from '../components/Page';
import { DetailSkeleton } from '../components/Skeleton';
import { formatLongDate, formatRange, formatTimeRange } from '../format';
import { useAction } from '../hooks/useAction';
import { useAsync } from '../hooks/useAsync';

const MAX_PER_RESERVATION = 10;

export function EventDetailPage() {
  const { id = '' } = useParams();
  const event = useAsync(`event:${id}`, async (signal) => {
    const details = await getPublishedEvent(id, signal);
    rememberTicketTypes(details, details.ticketTypes);

    return details;
  });

  // A malformed id is a 400 from the UUID pipe; to a visitor it is the same as a missing event.
  if (isStatus(event.error, 404, 400)) {
    return (
      <StatusPage
        title="This event is not available"
        actions={
          <Link to="/" className="btn btn-primary">
            Browse events
          </Link>
        }
      >
        It may not exist, or it is not on sale yet.
      </StatusPage>
    );
  }

  if (event.error !== null) {
    return <ErrorMessage error={event.error} onRetry={event.reload} />;
  }

  if (event.data === null) {
    return <DetailSkeleton />;
  }

  const details = event.data;

  return (
    <>
      <PageTitle title={details.name} />
      <BackLink to="/">All events</BackLink>
      <EventCover id={details.id} className="event-banner" />

      <div className="event-heading">
        <DateTile iso={details.startsAt} size="lg" />
        <div className="event-heading-text">
          <h1>{details.name}</h1>
          <p className="muted">{formatRange(details.startsAt, details.endsAt)}</p>
        </div>
      </div>

      <div className="event-layout">
        <article className="card">
          <h2>About this event</h2>
          <p className="description" style={{ marginTop: '0.75rem' }}>
            {details.description === null || details.description === '' ? 'No description yet.' : details.description}
          </p>
          <ul className="detail-list">
            <li>
              <span className="icon-tile">
                <Icon name="calendar" size={17} />
              </span>
              <span>
                <span className="detail-label">Date</span>
                <span className="detail-value">{formatLongDate(details.startsAt)}</span>
              </span>
            </li>
            <li>
              <span className="icon-tile">
                <Icon name="clock" size={17} />
              </span>
              <span>
                <span className="detail-label">Time</span>
                <span className="detail-value">{formatTimeRange(details.startsAt, details.endsAt)}</span>
              </span>
            </li>
          </ul>
        </article>

        <aside className="card tickets-panel" aria-labelledby="tickets-heading">
          <div className="section-title">
            <h2 id="tickets-heading">Tickets</h2>
            {event.loading && (
              <span className="muted" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: '0.8rem' }}>
                <Spinner /> Updating
              </span>
            )}
          </div>
          {details.ticketTypes.length === 0 ? (
            <p className="muted">No ticket types.</p>
          ) : (
            <ul className="tier-list">
              {details.ticketTypes.map((ticketType) => (
                <TicketTypeRow key={ticketType.id} ticketType={ticketType} onChanged={event.reload} />
              ))}
            </ul>
          )}
        </aside>
      </div>
    </>
  );
}

function TicketTypeRow({ ticketType, onChanged }: { ticketType: TicketTypeResponse; onChanged: () => void }) {
  const { state } = useAuth();
  const location = useLocation();
  const [quantity, setQuantity] = useState('1');
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [quantityError, setQuantityError] = useState<string | undefined>(undefined);
  const { busy, run } = useAction();
  const inputId = `quantity-${ticketType.id}`;
  const current = Number(quantity) || 1;

  async function handleReserve(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    setOutcome(null);
    setQuantityError(undefined);

    await run(async () => {
      try {
        const reservation = await createReservation(ticketType.id, Number(quantity));
        setOutcome({
          kind: 'ok',
          text: `Holding ${String(reservation.quantity)} × ${ticketType.name}. Confirm it in My reservations before the hold runs out.`,
        });
      } catch (caught: unknown) {
        setQuantityError(fieldErrors(caught).quantity);
        setOutcome({ kind: 'bad', text: describeError(caught) });
      } finally {
        // Success or a 409, the count on screen is now stale.
        onChanged();
      }
    });
  }

  function step(delta: number) {
    setQuantity(String(Math.min(MAX_PER_RESERVATION, Math.max(1, current + delta))));
  }

  return (
    <li className="card tier">
      <div className="tier-head">
        <h3>{ticketType.name}</h3>
        <span className="price">
          <strong>{ticketType.priceCredits.toLocaleString()}</strong>
          <span>credits</span>
        </span>
      </div>

      <AvailabilityMeter available={ticketType.quantityAvailable} total={ticketType.quantityTotal} />

      {state.status === 'authenticated' ? (
        // Not disabled at zero: the count is a snapshot, and the server decides.
        <form className="reserve-form" onSubmit={(formEvent) => void handleReserve(formEvent)}>
          <div className="field">
            <label htmlFor={inputId} className="label">
              Quantity
            </label>
            <div className={`stepper ${quantityError === undefined ? '' : 'is-invalid'}`}>
              <button type="button" aria-label="One fewer" disabled={current <= 1} onClick={() => step(-1)}>
                <Icon name="minus" size={15} />
              </button>
              <input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_PER_RESERVATION}
                required
                value={quantity}
                aria-invalid={quantityError !== undefined}
                aria-describedby={quantityError === undefined ? undefined : `${inputId}-error`}
                onChange={(changeEvent) => setQuantity(changeEvent.target.value)}
              />
              <button
                type="button"
                aria-label="One more"
                disabled={current >= MAX_PER_RESERVATION}
                onClick={() => step(1)}
              >
                <Icon name="plus" size={15} />
              </button>
            </div>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? (
              <>
                <Spinner />
                Reserving…
              </>
            ) : (
              'Reserve'
            )}
          </button>
        </form>
      ) : state.status === 'anonymous' ? (
        <Link to="/login" state={{ from: location.pathname }} className="btn tier-signin">
          <Icon name="user" size={16} />
          Sign in to reserve
        </Link>
      ) : null}

      {quantityError !== undefined && <FieldError id={`${inputId}-error`}>{quantityError}</FieldError>}
      <OutcomeMessage outcome={outcome}>
        <Link to="/reservations">
          Go to My reservations <Icon name="arrowRight" size={14} />
        </Link>
      </OutcomeMessage>
    </li>
  );
}
