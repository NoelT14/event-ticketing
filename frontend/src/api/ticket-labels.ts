import { readCache, writeCache } from '../session-cache';
import type { EventResponse, TicketTypeResponse } from './types';

export interface TicketTypeInfo {
  eventId: string;
  eventName: string;
  tierName: string;
}

type LabelMap = Record<string, TicketTypeInfo>;

const KEY = 'ticket-labels';

function isLabelMap(value: unknown): value is LabelMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The API has no GET for a ticket type, so names are remembered from event pages already seen.
export function rememberTicketTypes(event: Pick<EventResponse, 'id' | 'name'>, ticketTypes: TicketTypeResponse[]): void {
  const map = { ...(readCache(KEY, isLabelMap) ?? {}) };

  for (const ticketType of ticketTypes) {
    map[ticketType.id] = { eventId: event.id, eventName: event.name, tierName: ticketType.name };
  }

  writeCache(KEY, map);
}

export function ticketTypeInfo(id: string): TicketTypeInfo | null {
  return readCache(KEY, isLabelMap)?.[id] ?? null;
}
