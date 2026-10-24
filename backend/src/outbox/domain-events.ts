export const DomainEvent = {
  ReservationCreated: 'reservation.created',
  ReservationExpired: 'reservation.expired',
  PaymentCompleted: 'payment.completed',
} as const;

// Ids and facts, never entities: a serialized entity ties the event to the schema.
export type ReservationCreatedPayload = {
  reservationId: string;
  ticketTypeId: string;
  userId: string;
  quantity: number;
  expiresAt: string;
};

export type ReservationExpiredPayload = {
  reservationId: string;
  ticketTypeId: string;
  quantity: number;
};

// v2 added ticketTypeId and quantity, which the sales projection needs.
export type PaymentCompletedPayload = {
  paymentId: string;
  reservationId: string;
  userId: string;
  ticketTypeId: string;
  quantity: number;
  amountCredits: number;
};

export type DomainEventPayloads = {
  [DomainEvent.ReservationCreated]: ReservationCreatedPayload;
  [DomainEvent.ReservationExpired]: ReservationExpiredPayload;
  [DomainEvent.PaymentCompleted]: PaymentCompletedPayload;
};

export type DomainEventName = keyof DomainEventPayloads;

// Written with every event. Bump it whenever a payload changes shape.
export const DomainEventVersion: { readonly [E in DomainEventName]: number } = {
  [DomainEvent.ReservationCreated]: 1,
  [DomainEvent.ReservationExpired]: 1,
  [DomainEvent.PaymentCompleted]: 2,
};

// One payment per reservation, so all three share its aggregate and its order.
export type AggregateType = 'reservation';
