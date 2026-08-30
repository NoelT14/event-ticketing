/** One field that failed validation, and every rule it broke. */
export interface ValidationFailureDetail {
  field: string;
  constraints: string[];
}

/**
 * The single shape every error leaves this API in, whatever threw it.
 * A predictable envelope is what lets a client handle failures generically.
 */
export interface ApiErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  path: string;
  timestamp: string;
  details?: ValidationFailureDetail[];
}

export function isValidationFailureDetail(
  value: unknown,
): value is ValidationFailureDetail {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { field?: unknown; constraints?: unknown };

  return (
    typeof candidate.field === 'string' &&
    Array.isArray(candidate.constraints) &&
    candidate.constraints.every((constraint) => typeof constraint === 'string')
  );
}
