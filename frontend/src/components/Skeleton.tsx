function Bar({ width, height = 12 }: { width: string; height?: number }) {
  return <div className="skeleton" style={{ width, height }} />;
}

export function EventGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="event-grid" aria-busy="true">
      <span className="visually-hidden" role="status">
        Loading events
      </span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton-card" aria-hidden="true">
          <div className="skeleton skeleton-cover" />
          <div className="skeleton-card-body">
            <Bar width="75%" height={16} />
            <Bar width="55%" />
            <Bar width="35%" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ListSkeleton({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div className="stack" aria-busy="true">
      <span className="visually-hidden" role="status">
        Loading {label}
      </span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="card" aria-hidden="true" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
          <div className="skeleton" style={{ width: 44, height: 44, borderRadius: 10 }} />
          <div style={{ display: 'grid', gap: 8, flex: 1 }}>
            <Bar width="45%" height={14} />
            <Bar width="30%" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <div aria-busy="true">
      <span className="visually-hidden" role="status">
        Loading the event
      </span>
      <div className="skeleton event-banner" aria-hidden="true" />
      <div className="stack" style={{ marginTop: 24 }} aria-hidden="true">
        <Bar width="45%" height={28} />
        <Bar width="30%" />
        <Bar width="80%" />
      </div>
    </div>
  );
}
