import { useState } from 'react';
import { Link } from 'react-router';
import { describeError } from '../api/errors';
import { cancelReservation, confirmReservation, listMyReservations } from '../api/reservations';
import { ticketTypeInfo } from '../api/ticket-labels';
import type { ReservationResponse, ReservationStatus } from '../api/types';
import { useAuth } from '../auth/useAuth';
import { Countdown } from '../components/Countdown';
import { ErrorMessage, OutcomeMessage, type Outcome } from '../components/Feedback';
import { Icon } from '../components/Icon';
import { CopyButton, EmptyState, PageHeader, PageTitle } from '../components/Page';
import { Pagination } from '../components/Pagination';
import { ListSkeleton } from '../components/Skeleton';
import { formatCredits, formatDateTime } from '../format';
import { useAction } from '../hooks/useAction';
import { useAsync } from '../hooks/useAsync';
import { PAGE_SIZE, useOffset } from '../hooks/useOffset';

const STATUS: Record<ReservationStatus, { label: string; tone: string }> = {
  PENDING: { label: 'Held', tone: 'badge-warning' },
  CONFIRMED: { label: 'Paid', tone: 'badge-success' },
  EXPIRED: { label: 'Expired', tone: '' },
  CANCELLED: { label: 'Cancelled', tone: '' },
};

export function ReservationsPage() {
  const { state, reloadUser } = useAuth();
  const offset = useOffset();
  const reservations = useAsync(`reservations:${String(offset)}`, (signal) =>
    listMyReservations({ limit: PAGE_SIZE, offset }, signal),
  );
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();
  const { reload } = reservations;

  // Every action changes the list and the balance; refetch both rather than patch locally.
  async function act(action: () => Promise<string>) {
    setOutcome(null);

    await run(async () => {
      let next: Outcome;

      try {
        next = { kind: 'ok', text: await action() };
      } catch (caught: unknown) {
        next = { kind: 'bad', text: describeError(caught) };
      }

      reload();
      const user = await reloadUser().catch(() => null);

      if (next.kind === 'ok' && user !== null) {
        next = { kind: 'ok', text: `${next.text} Balance now ${formatCredits(user.credits)}.` };
      }

      setOutcome(next);
    });
  }

  function cancel(reservation: ReservationResponse) {
    void act(async () => {
      await cancelReservation(reservation.id);

      return `Cancelled. ${String(reservation.quantity)} ticket(s) went back on sale.`;
    });
  }

  function confirm(reservation: ReservationResponse) {
    void act(async () => {
      const { payment } = await confirmReservation(reservation.id);

      return `Paid ${formatCredits(payment.amountCredits)}. Your tickets are confirmed.`;
    });
  }

  return (
    <>
      <PageTitle title="My reservations" />
      <PageHeader
        title="My reservations"
        subtitle="A hold keeps tickets aside for a short time. Confirm it to pay with credits, or cancel to release them."
        actions={
          <Link to="/" className="btn">
            <Icon name="calendar" size={16} />
            Browse events
          </Link>
        }
      />

      {state.status === 'authenticated' && (
        <div className="stat-grid">
          <div className="card stat">
            <span className="icon-tile">
              <Icon name="coins" size={20} />
            </span>
            <div className="stat-body">
              <span className="stat-label">Credit balance</span>
              <span className="stat-value">
                {state.user.credits.toLocaleString()} <small>credits</small>
              </span>
              <span className="stat-hint">Confirming a hold pays from this balance.</span>
            </div>
          </div>
          <div className="card stat">
            <span className="icon-tile">
              <Icon name="user" size={20} />
            </span>
            <div className="stat-body">
              <span className="stat-label">Account id</span>
              <div className="copy-value">
                <code data-account-id>{state.user.id}</code>
                <CopyButton value={state.user.id} />
              </div>
              <span className="stat-hint">An admin needs this to grant you credits.</span>
            </div>
          </div>
        </div>
      )}

      <div className="stack">
        <OutcomeMessage outcome={outcome} />

        {reservations.error !== null && <ErrorMessage error={reservations.error} onRetry={reservations.reload} />}
        {reservations.data === null && reservations.error === null && <ListSkeleton label="your reservations" />}

        {reservations.data !== null && reservations.data.items.length === 0 && (
          <EmptyState
            icon="ticket"
            title="No reservations yet"
            action={
              <Link to="/" className="btn btn-primary">
                Browse events
              </Link>
            }
          >
            Pick an event and reserve a ticket. It will show up here while you decide.
          </EmptyState>
        )}

        {reservations.data !== null && reservations.data.items.length > 0 && (
          <>
            <ul className="reservation-list">
              {reservations.data.items.map((reservation) => (
                <ReservationRow
                  key={reservation.id}
                  reservation={reservation}
                  busy={busy}
                  onConfirm={() => confirm(reservation)}
                  onCancel={() => cancel(reservation)}
                  onElapsed={reload}
                />
              ))}
            </ul>
            <Pagination offset={offset} limit={reservations.data.limit} total={reservations.data.total} />
          </>
        )}
      </div>
    </>
  );
}

interface ReservationRowProps {
  reservation: ReservationResponse;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onElapsed: () => void;
}

function ReservationRow({ reservation, busy, onConfirm, onCancel, onElapsed }: ReservationRowProps) {
  const info = ticketTypeInfo(reservation.ticketTypeId);
  const status = STATUS[reservation.status];
  const pending = reservation.status === 'PENDING';
  const tickets = `${String(reservation.quantity)} ticket${reservation.quantity === 1 ? '' : 's'}`;

  return (
    <li className={`card reservation is-${reservation.status.toLowerCase()}`}>
      <span className="icon-tile">
        <Icon name="ticket" size={20} />
      </span>

      <div className="reservation-main">
        <h2 className="reservation-title">
          {info === null ? 'Reservation' : <Link to={`/events/${info.eventId}`}>{info.eventName}</Link>}
        </h2>
        <div className="reservation-meta">
          <span>
            {info === null ? (
              <span title={reservation.ticketTypeId}>Ticket type {reservation.ticketTypeId.slice(0, 8)}</span>
            ) : (
              info.tierName
            )}
            {' · '}
            {tickets}
          </span>
          <span>
            <Icon name="calendar" size={14} />
            Reserved {formatDateTime(reservation.createdAt)}
          </span>
          {pending && <Countdown until={reservation.expiresAt} onElapsed={onElapsed} />}
        </div>
      </div>

      <div className="reservation-side">
        <span className={`badge badge-dot ${status.tone}`}>{status.label}</span>
        {pending && (
          <div className="reservation-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onConfirm}>
              Confirm and pay
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
