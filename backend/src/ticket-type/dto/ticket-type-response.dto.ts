import { TicketType } from '../ticket-type.entity.js';

export interface TicketTypeResponse {
  id: string;
  eventId: string;
  name: string;
  priceCredits: number;
  quantityTotal: number;
  quantityAvailable: number;
}

export function toTicketTypeResponse(
  ticketType: TicketType,
): TicketTypeResponse {
  return {
    id: ticketType.id,
    eventId: ticketType.eventId,
    name: ticketType.name,
    priceCredits: ticketType.priceCredits,
    quantityTotal: ticketType.quantityTotal,
    quantityAvailable: ticketType.quantityAvailable,
  };
}
