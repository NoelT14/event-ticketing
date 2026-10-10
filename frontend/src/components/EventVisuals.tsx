import type { CSSProperties } from 'react';
import type { EventStatus } from '../api/types';
import { Icon } from './Icon';

// A curated set of hues that all read well behind white dots and a date tile.
const HUES = [245, 265, 290, 320, 345, 200, 215, 175, 25];

function hueFor(id: string): number {
  let hash = 0;

  for (const char of id) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }

  return HUES[hash % HUES.length] ?? HUES[0] ?? 245;
}

/** Events carry no image, so each gets a stable gradient derived from its id. */
export function EventCover({ id, className = '' }: { id: string; className?: string }) {
  const style = { '--hue': String(hueFor(id)) } as CSSProperties;

  return (
    <div className={`cover ${className}`} style={style} aria-hidden="true">
      <span className="cover-mark">
        <Icon name="ticket" size={120} />
      </span>
    </div>
  );
}

const month = new Intl.DateTimeFormat(undefined, { month: 'short' });
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });

export function DateTile({ iso, size = 'md' }: { iso: string; size?: 'sm' | 'md' | 'lg' }) {
  const date = new Date(iso);

  return (
    <time className={`date-tile is-${size}`} dateTime={iso} title={full.format(date)}>
      <span className="date-tile-month">{month.format(date)}</span>
      <span className="date-tile-day">{day.format(date)}</span>
    </time>
  );
}

/** Availability is a snapshot; the bar is information, never a gate. */
export function AvailabilityMeter({ available, total }: { available: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, available / total)) : 0;
  const low = ratio <= 0.2;

  return (
    <div className="tier-stock">
      <div className={`meter ${low ? 'is-low' : ''}`} aria-hidden="true">
        <div className="meter-fill" style={{ width: `${String(Math.round(ratio * 100))}%` }} />
      </div>
      <div className="tier-stock-text">
        <span>
          {available} of {total} left
        </span>
        {low && available > 0 && <span>Few left</span>}
      </div>
    </div>
  );
}

export function EventStatusBadge({ status }: { status: EventStatus }) {
  return <span className={`badge badge-dot ${status === 'PUBLISHED' ? 'badge-success' : ''}`}>{status}</span>;
}
