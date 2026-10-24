export interface TicketTypeSalesResponse {
  ticketTypeId: string;
  name: string;
  ticketsSold: number;
  creditsEarned: number;
}

export interface EventSalesResponse {
  eventId: string;
  ticketTypes: TicketTypeSalesResponse[];
}
