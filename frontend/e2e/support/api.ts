import { randomUUID } from 'node:crypto';
import { API_URL, BROWSER_ADMIN_EMAIL, BROWSER_ADMIN_PASSWORD } from './env.ts';

export const PASSWORD = 'browser-test-password';

export interface Account {
  id: string;
  email: string;
  token: string;
}

// Unique per run: the tests share the dev database and never truncate it.
export function uniqueEmail(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
}

async function call<T>(method: 'GET' | 'POST', path: string, token: string | null, body?: unknown): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${String(response.status)}: ${text}`);
  }

  return (text === '' ? undefined : JSON.parse(text)) as T;
}

async function login(email: string, password: string): Promise<string> {
  return (await call<{ accessToken: string }>('POST', '/auth/login', null, { email, password })).accessToken;
}

export async function register(prefix: string): Promise<Account> {
  const email = uniqueEmail(prefix);
  const { id } = await call<{ id: string }>('POST', '/auth/register', null, { email, password: PASSWORD });

  return { id, email, token: await login(email, PASSWORD) };
}

// Created by `npm run seed:admin`, which the backend web server runs before it starts.
export async function adminToken(): Promise<string> {
  return login(BROWSER_ADMIN_EMAIL, BROWSER_ADMIN_PASSWORD);
}

export interface PublishedEvent {
  organizer: Account;
  eventId: string;
  tierId: string;
}

// An organization, its organizer, and a published event with one 25-credit tier.
export async function publishedEvent(name: string): Promise<PublishedEvent> {
  const admin = await adminToken();
  // Organization names are unique, and earlier runs' organizations are still there.
  const organization = await call<{ id: string }>('POST', '/organizations', admin, {
    name: `${name} ${randomUUID().slice(0, 8)}`,
  });
  const organizer = await register('organizer');

  await call('POST', `/organizations/${organization.id}/organizers`, admin, { userId: organizer.id });

  const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  const endsAt = new Date(startsAt.getTime() + 3 * 60 * 60 * 1000);
  const event = await call<{ id: string }>('POST', `/organizations/${organization.id}/events`, organizer.token, {
    name,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
  });
  const tier = await call<{ id: string }>('POST', `/events/${event.id}/ticket-types`, organizer.token, {
    name: 'General',
    priceCredits: 25,
    quantityTotal: 100,
  });

  await call('POST', `/events/${event.id}/publish`, organizer.token);

  return { organizer, eventId: event.id, tierId: tier.id };
}

export async function buyTickets(buyer: Account, tierId: string, quantity: number): Promise<void> {
  const reservation = await call<{ id: string }>('POST', '/reservations', buyer.token, { ticketTypeId: tierId, quantity });

  await call('POST', `/reservations/${reservation.id}/confirm`, buyer.token);
}

export async function requestPasswordReset(email: string): Promise<void> {
  await call('POST', '/auth/password-reset', null, { email });
}
