import { EventStatus } from '../events-status.js';
import { Event } from '../event.entity.js';

export interface EventResponse {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  status: EventStatus;
}

export function toEventResponse(event: Event): EventResponse {
  return {
    id: event.id,
    organizationId: event.organizationId,
    name: event.name,
    description: event.description,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    status: event.status,
  };
}
