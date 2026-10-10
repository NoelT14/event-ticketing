import type { AccessTokenResponse } from './types';

/** Mirrors the error envelope produced by the backend's global exception filter. */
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
  readonly retryAfterSeconds: number | null;

  constructor(response: ApiErrorResponse, retryAfterSeconds: number | null = null) {
    super(response.message);
    this.name = 'ApiError';
    this.statusCode = response.statusCode;
    this.details = response.details ?? [];
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function parseRetryAfter(header: string | null): number | null {
  if (header === null) {
    return null;
  }

  const seconds = Number(header);

  if (Number.isFinite(seconds)) {
    return Math.max(0, Math.ceil(seconds));
  }

  const date = Date.parse(header);

  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

// Relative only: the Vite proxy (and Nginx later) serve the API on this origin.
const API_BASE = '/api/v1';

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { statusCode?: unknown; message?: unknown };

  return typeof candidate.statusCode === 'number' && typeof candidate.message === 'string';
}

function isAccessTokenResponse(value: unknown): value is AccessTokenResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { accessToken?: unknown };

  return typeof candidate.accessToken === 'string';
}

// In memory only, never localStorage: any injected script could read it there.
let accessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function hasAccessToken(): boolean {
  return accessToken !== null;
}

type SessionLostListener = () => void;
const sessionLostListeners = new Set<SessionLostListener>();

/** Called when a refresh fails mid-session, so the UI can drop to signed out. */
export function onSessionLost(listener: SessionLostListener): () => void {
  sessionLostListeners.add(listener);

  return () => {
    sessionLostListeners.delete(listener);
  };
}

async function postRefresh(): Promise<string | null> {
  const response = await fetch(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    return null;
  }

  const payload: unknown = await response.json().catch(() => null);

  return isAccessTokenResponse(payload) ? payload.accessToken : null;
}

let refreshInFlight: Promise<string | null> | null = null;

/**
 * Single-flight: every caller shares one request, because presenting a rotated
 * refresh token makes the server revoke the whole session.
 */
export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight !== null) {
    return refreshInFlight;
  }

  // Web Locks extend single-flight across tabs; refresh is never aborted mid-rotation.
  const run = (): Promise<string | null> =>
    'locks' in navigator
      ? navigator.locks.request('auth-refresh', postRefresh)
      : postRefresh();

  refreshInFlight = run()
    .catch(() => null)
    .then((token) => {
      setAccessToken(token);

      return token;
    })
    .finally(() => {
      refreshInFlight = null;
    });

  return refreshInFlight;
}

type Method = 'GET' | 'POST' | 'PATCH';

export interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** Off for login/refresh/logout, where a 401 is an answer, not an expired token. */
  retryOnUnauthorized?: boolean;
}

function send(
  method: Method,
  path: string,
  token: string | null,
  options: RequestOptions,
): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }

  return fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
}

async function request<T>(method: Method, path: string, options: RequestOptions = {}): Promise<T> {
  const sentWith = accessToken;
  let response = await send(method, path, sentWith, options);

  if (response.status === 401 && (options.retryOnUnauthorized ?? true)) {
    // Another caller may already have refreshed while this request was in flight.
    const fresh =
      accessToken !== null && accessToken !== sentWith ? accessToken : await refreshAccessToken();

    if (fresh !== null) {
      response = await send(method, path, fresh, options);
    }

    // Retried once; a second 401 means the session is gone.
    if (response.status === 401 && (sentWith !== null || fresh !== null)) {
      setAccessToken(null);
      sessionLostListeners.forEach((listener) => {
        listener();
      });
    }
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const retryAfter = parseRetryAfter(response.headers.get('Retry-After'));

    if (isApiErrorResponse(payload)) {
      throw new ApiError(payload, retryAfter);
    }

    // No envelope: the proxy answered, or the server is down.
    throw new ApiError(
      {
        statusCode: response.status,
        error: response.statusText,
        message: `Request failed with status ${String(response.status)}`,
        path,
        timestamp: new Date().toISOString(),
      },
      retryAfter,
    );
  }

  return payload as T;
}

export function apiGet<T>(path: string, options?: Omit<RequestOptions, 'body'>): Promise<T> {
  return request<T>('GET', path, options);
}

export function apiPost<T>(path: string, options?: RequestOptions): Promise<T> {
  return request<T>('POST', path, options);
}

export function apiPatch<T>(path: string, options?: RequestOptions): Promise<T> {
  return request<T>('PATCH', path, options);
}
