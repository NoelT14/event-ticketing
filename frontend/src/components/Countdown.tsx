import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

/** Display only. At zero it asks the server instead of deciding the reservation expired. */
export function Countdown({ until, onElapsed }: { until: string; onElapsed: () => void }) {
  const deadline = Date.parse(until);
  const [now, setNow] = useState(() => Date.now());
  const fired = useRef(false);
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));

  useEffect(() => {
    if (remaining === 0) {
      if (!fired.current) {
        fired.current = true;
        onElapsed();
      }

      return;
    }

    const timer = window.setTimeout(() => setNow(Date.now()), 1000);

    return () => window.clearTimeout(timer);
  }, [remaining, onElapsed]);

  if (remaining === 0) {
    return (
      <span className="countdown is-done">
        <Icon name="clock" size={15} />
        Hold time is over
      </span>
    );
  }

  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, '0');

  return (
    <span
      className={`countdown ${remaining <= 60 ? 'is-urgent' : ''}`}
      aria-label={`${String(minutes)} minutes ${seconds} seconds left`}
    >
      <Icon name="clock" size={15} />
      {minutes}:{seconds} left
    </span>
  );
}
