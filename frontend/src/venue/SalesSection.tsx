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
