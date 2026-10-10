const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const shortWhen = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const timeOnly = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayOnly = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** "Jan 29, 2027, 9:00 – 11:30 PM": the browser collapses whatever the two ends share. */
export function formatRange(startsAt: string, endsAt: string): string {
  return dateTime.formatRange(new Date(startsAt), new Date(endsAt));
}

export function formatWhen(iso: string): string {
  return shortWhen.format(new Date(iso));
}

export function formatLongDate(iso: string): string {
  return longDate.format(new Date(iso));
}

export function formatTimeRange(startsAt: string, endsAt: string): string {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  const range = `${timeOnly.format(start)} – ${timeOnly.format(end)}`;

  return start.toDateString() === end.toDateString() ? range : `${range} (ends ${dayOnly.format(end)})`;
}

export function formatCredits(amount: number): string {
  return `${amount.toLocaleString()} credit${amount === 1 ? '' : 's'}`;
}

/** ISO string to the `YYYY-MM-DDTHH:mm` a datetime-local input wants, in local time. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const offsetMs = date.getTimezoneOffset() * 60_000;

  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

/** A datetime-local value is local time with no zone; send the server an explicit instant. */
export function fromLocalInput(value: string): string {
  return new Date(value).toISOString();
}
