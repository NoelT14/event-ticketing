import { IsInt, IsISO8601, IsUUID, Min } from 'class-validator';

// What a consumer accepts, one class per event version it understands.

export class ReservationCreatedV1 {
  @IsUUID()
  reservationId: string;

  @IsUUID()
  ticketTypeId: string;

  @IsUUID()
  userId: string;

  @IsInt()
  @Min(1)
  quantity: number;

  @IsISO8601()
  expiresAt: string;
}

export class PaymentCompletedV1 {
  @IsUUID()
  paymentId: string;

  @IsUUID()
  reservationId: string;

  @IsUUID()
  userId: string;

  @IsInt()
  @Min(1)
  amountCredits: number;
}

// Additive over v1: a v1 reader would still accept a v2 message.
export class PaymentCompletedV2 extends PaymentCompletedV1 {
  @IsUUID()
  ticketTypeId: string;

  @IsInt()
  @Min(1)
  quantity: number;
}
