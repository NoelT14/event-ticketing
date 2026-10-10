import { apiGet, apiPost } from './client';
import { pageQuery, type PageQuery } from './events';
import type { ConfirmationResponse, Paginated, ReservationResponse } from './types';

export function createReservation(ticketTypeId: string, quantity: number): Promise<ReservationResponse> {
  return apiPost('/reservations', { body: { ticketTypeId, quantity } });
}

export function listMyReservations(page: PageQuery, signal?: AbortSignal): Promise<Paginated<ReservationResponse>> {
  return apiGet(`/reservations${pageQuery(page)}`, { signal });
}

export function cancelReservation(id: string): Promise<ReservationResponse> {
  return apiPost(`/reservations/${encodeURIComponent(id)}/cancel`);
}

export function confirmReservation(id: string): Promise<ConfirmationResponse> {
  return apiPost(`/reservations/${encodeURIComponent(id)}/confirm`);
}
