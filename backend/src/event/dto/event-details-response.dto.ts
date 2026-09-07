import {
  TicketTypeResponse,
  toTicketTypeResponse,
} from '../../ticket-type/dto/ticket-type-response.dto.js';
import { TicketType } from '../../ticket-type/ticket-type.entity.js';
import { EventResponse, toEventResponse } from './event-response.dto.js';
import { Event } from '../event.entity.js';

export interface EventDetailsResponse extends EventResponse {
  ticketTypes: TicketTypeResponse[];
}

export function toEventDetailsReponse(
  event: Event,
  ticketTypes: TicketType[],
): EventDetailsResponse {
  return {
    ...toEventResponse(event),
    ticketTypes: ticketTypes.map(toTicketTypeResponse),
  };
}
