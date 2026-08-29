/**
 * Mirrors the error envelope produced by the backend's global exception
 * filter. Keeping the shapes in sync by hand is fine while there is one
 * endpoint; if this grows, generate it from the API instead of duplicating it.
 */
export interface ValidationFailureDetail {
  field: string;
  constraints: string[];
}

export interface ApiErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  path: string;
  timestamp: string;
  details?: ValidationFailureDetail[];
}

export class ApiError extends Error {
  readonly statusCode: number;
  readonly details: ValidationFailureDetail[];

  constructor(response: ApiErrorResponse) {
    super(response.message);
    this.name = 'ApiError';
    this.statusCode = response.statusCode;
    this.details = response.details ?? [];
  }
}

const API_BASE = '/api/v1';

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { statusCode?: unknown; message?: unknown };

  return typeof candidate.statusCode === 'number' && typeof candidate.message === 'string';
}

/**
 * Relative path only. The Vite dev proxy, and Nginx later, put the API on the
 * same origin as this app, so there is no base URL to configure per
 * environment and no absolute host to leak into the bundle.
 */
export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { Accept: 'application/json' },
    signal,
  });

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    if (isApiErrorResponse(payload)) {
      throw new ApiError(payload);
    }

    throw new Error(`Request to ${path} failed with status ${String(response.status)}`);
  }

  return payload as T;
}
