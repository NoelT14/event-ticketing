import type { Request, Response } from 'express';
import type { IssuedRefreshToken } from './refresh-token.service.js';

export const REFRESH_COOKIE_NAME = 'refresh_token';

// Scoped to /auth so it is not attached to every API call. It covers refresh
// and logout, the only two endpoints that need it.
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

const BASE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: REFRESH_COOKIE_PATH,
} as const;

export function setRefreshCookie(
  response: Response,
  token: IssuedRefreshToken,
): void {
  response.cookie(REFRESH_COOKIE_NAME, token.value, {
    ...BASE_OPTIONS,
    expires: token.expiresAt,
  });
}

export function clearRefreshCookie(response: Response): void {
  response.clearCookie(REFRESH_COOKIE_NAME, BASE_OPTIONS);
}

export function readRefreshCookie(request: Request): string | undefined {
  const cookies: unknown = request.cookies;

  if (typeof cookies !== 'object' || cookies === null) {
    return undefined;
  }

  const value = (cookies as Record<string, unknown>)[REFRESH_COOKIE_NAME];

  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
