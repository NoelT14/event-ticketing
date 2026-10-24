import { apiGet, apiPost } from './client';
import type { AccessTokenResponse, UserResponse } from './types';

export interface Credentials {
  email: string;
  password: string;
}

export function login(credentials: Credentials): Promise<AccessTokenResponse> {
  return apiPost<AccessTokenResponse>('/auth/login', {
    body: credentials,
    retryOnUnauthorized: false,
  });
}

export function register(credentials: Credentials): Promise<UserResponse> {
  return apiPost<UserResponse>('/auth/register', { body: credentials, retryOnUnauthorized: false });
}

export function logout(): Promise<void> {
  return apiPost<void>('/auth/logout', { retryOnUnauthorized: false });
}

export function fetchMe(signal?: AbortSignal): Promise<UserResponse> {
  return apiGet<UserResponse>('/auth/me', { signal });
}

export function requestPasswordReset(email: string): Promise<void> {
  return apiPost<void>('/auth/password-reset', { body: { email }, retryOnUnauthorized: false });
}

export function confirmPasswordReset(token: string, password: string): Promise<void> {
  return apiPost<void>('/auth/password-reset/confirm', { body: { token, password }, retryOnUnauthorized: false });
}
