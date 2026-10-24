import { apiGet, apiPatch, apiPost } from './client';
import type { EventDetailsResponse, EventResponse, EventSalesResponse, Paginated, TicketTypeResponse } from './types';

export interface PageQuery {
  limit: number;
  offset: number;
}

export function pageQuery({ limit, offset }: PageQuery): string {
  return `?limit=${String(limit)}&offset=${String(offset)}`;
}

export function listPublishedEvents(page: PageQuery, signal?: AbortSignal): Promise<Paginated<EventResponse>> {
  return apiGet(`/events${pageQuery(page)}`, { signal });
}

export function getPublishedEvent(id: string, signal?: AbortSignal): Promise<EventDetailsResponse> {
  return apiGet(`/events/${encodeURIComponent(id)}`, { signal });
}

export function listOrganizationEvents(
  organizationId: string,
  page: PageQuery,
  signal?: AbortSignal,
): Promise<Paginated<EventResponse>> {
  return apiGet(`/organizations/${encodeURIComponent(organizationId)}/events${pageQuery(page)}`, { signal });
}

export interface EventInput {
  name: string;
  description?: string;
  startsAt: string;
  endsAt: string;
}

export function createEvent(organizationId: string, input: EventInput): Promise<EventResponse> {
  return apiPost(`/organizations/${encodeURIComponent(organizationId)}/events`, { body: input });
}

export function updateEvent(id: string, input: Partial<EventInput>): Promise<EventResponse> {
  return apiPatch(`/events/${encodeURIComponent(id)}`, { body: input });
}

export function publishEvent(id: string): Promise<EventResponse> {
  return apiPost(`/events/${encodeURIComponent(id)}/publish`);
}

export interface TicketTypeInput {
  name: string;
  priceCredits: number;
  quantityTotal: number;
}

export function createTicketType(eventId: string, input: TicketTypeInput): Promise<TicketTypeResponse> {
  return apiPost(`/events/${encodeURIComponent(eventId)}/ticket-types`, { body: input });
}

export function updateTicketType(id: string, input: Partial<TicketTypeInput>): Promise<TicketTypeResponse> {
  return apiPatch(`/ticket-types/${encodeURIComponent(id)}`, { body: input });
}

export function getEventSales(eventId: string, signal?: AbortSignal): Promise<EventSalesResponse> {
  return apiGet(`/events/${encodeURIComponent(eventId)}/sales`, { signal });
}
