export type Role = 'USER' | 'ORGANIZER' | 'ADMIN';

export interface UserResponse {
  id: string;
  email: string;
  role: Role;
  organizationId: string | null;
  credits: number;
}

export interface AccessTokenResponse {
  accessToken: string;
  expiresIn: number;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export type EventStatus = 'DRAFT' | 'PUBLISHED';

export interface EventResponse {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  status: EventStatus;
}

export interface TicketTypeResponse {
  id: string;
  eventId: string;
  name: string;
  priceCredits: number;
  quantityTotal: number;
  quantityAvailable: number;
}

export interface EventDetailsResponse extends EventResponse {
  ticketTypes: TicketTypeResponse[];
}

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

export type ReservationStatus = 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';

export interface ReservationResponse {
  id: string;
  userId: string;
  ticketTypeId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string;
  createdAt: string;
}

export interface PaymentResponse {
  id: string;
  reservationId: string;
  userId: string;
  amountCredits: number;
  createdAt: string;
}

export interface ConfirmationResponse {
  reservation: ReservationResponse;
  payment: PaymentResponse;
}

export interface OrganizationResponse {
  id: string;
  name: string;
}
