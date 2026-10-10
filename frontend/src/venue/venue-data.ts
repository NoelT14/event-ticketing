import { listOrganizationEvents } from '../api/events';
import type { EventResponse, TicketTypeResponse } from '../api/types';
import { readCache, writeCache } from '../session-cache';

const SCAN_PAGE = 50;
const SCAN_MAX_PAGES = 20;

/** The API has no organizer GET for one event (GET /events/:id hides drafts), so find it in the list. */
export async function findOrganizationEvent(
  organizationId: string,
  eventId: string,
  signal: AbortSignal,
): Promise<EventResponse | null> {
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    const result = await listOrganizationEvents(organizationId, { limit: SCAN_PAGE, offset: page * SCAN_PAGE }, signal);
    const match = result.items.find((event) => event.id === eventId);

    if (match !== undefined) {
      return match;
    }

    if (result.offset + result.items.length >= result.total) {
      return null;
    }
  }

  return null;
}

// Nor can a draft's ticket types be read back, so this tab remembers the ones it created or edited.
type DraftMap = Record<string, TicketTypeResponse[]>;

const KEY = 'draft-ticket-types';

function isDraftMap(value: unknown): value is DraftMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function rememberDraftTicketType(ticketType: TicketTypeResponse): void {
  const map = { ...(readCache(KEY, isDraftMap) ?? {}) };
  const others = (map[ticketType.eventId] ?? []).filter((existing) => existing.id !== ticketType.id);
  map[ticketType.eventId] = [...others, ticketType];
  writeCache(KEY, map);
}

export function draftTicketTypesFor(eventId: string): TicketTypeResponse[] {
  return readCache(KEY, isDraftMap)?.[eventId] ?? [];
}
