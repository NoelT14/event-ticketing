import { Payment } from '../payment.entity.js';

export interface PaymentResponse {
    id: string;
    reservationId: string;
    userId: string;
    amountCredits: number;
    createdAt: string;
}

export function toPaymentResponse(payment: Payment): PaymentResponse {
    return {
        id: payment.id,
        reservationId: payment.reservationId,
        userId: payment.userId,
        amountCredits: payment.amountCredits,
        createdAt: payment.createdAt.toISOString(),
    };
}
