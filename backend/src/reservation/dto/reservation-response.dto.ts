import { ReservationStatus } from "../reservation-status.js";
import { Reservation } from "../reservation.entity.js";


export interface ReservationResponse {
    id: string;
    userId: string;
    ticketTypeId: string;
    quantity: number;
    status: ReservationStatus;
    expiresAt: string;
    createdAt: string;
}



export function toReservationResponse(
    reservation: Reservation,
): ReservationResponse {
    return {
        id: reservation.id,
        userId: reservation.userId,
        ticketTypeId: reservation.ticketTypeId,
        quantity: reservation.quantity,
        status: reservation.status,
        expiresAt: reservation.expiresAt.toISOString(),
        createdAt: reservation.createdAt.toISOString(),
    };
}
