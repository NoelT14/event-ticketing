import { ApiError } from './client';

/** The one place an error becomes a sentence: 409s read as outcomes, 5xx as faults. */
export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof DOMException && error.name === 'AbortError'
      ? 'The request was cancelled.'
      : 'Could not reach the server. Check your connection and try again.';
  }

  const { statusCode, message } = error;

  if (statusCode === 400) {
    return error.details.length > 0 ? 'Some fields need attention.' : message;
  }

  if (statusCode === 401) {
    return 'Your session has ended. Please sign in again.';
  }

  if (statusCode === 403) {
    return 'Your account cannot do this.';
  }

  if (statusCode === 404) {
    return 'Not found, or not available to you.';
  }

  if (statusCode === 409) {
    return conflictSentence(message);
  }

  if (statusCode === 429) {
    return error.retryAfterSeconds === null
      ? 'Too many requests. Wait a moment and try again.'
      : `Too many requests. Try again in ${String(error.retryAfterSeconds)} seconds.`;
  }

  if (statusCode >= 500) {
    return 'Something went wrong on our side. Try again in a moment.';
  }

  return message;
}

const CONFLICTS: Record<string, string> = {
  'Not enough tickets left': 'Not enough tickets left for that quantity. The count has been refreshed.',
  'Not enough credits': 'You do not have enough credits to confirm this reservation.',
  'Reservation has expired': 'This reservation has expired and its tickets were released.',
  'Cannot publish an event with no ticket types': 'Add at least one ticket type before publishing.',
};

function conflictSentence(message: string): string {
  return CONFLICTS[message] ?? message;
}

export function isStatus(error: unknown, ...codes: number[]): error is ApiError {
  return error instanceof ApiError && codes.includes(error.statusCode);
}

/** Maps `details[]` onto form fields; each field gets its first constraint. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) {
    return {};
  }

  const result: Record<string, string> = {};

  for (const detail of error.details) {
    const first = detail.constraints[0];

    if (first !== undefined && !(detail.field in result)) {
      result[detail.field] = first;
    }
  }

  return result;
}
