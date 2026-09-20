import { ReservationResponse, toReservationResponse } from "../../reservation/dto/reservation-response.dto.js";
import { Reservation } from "../../reservation/reservation.entity.js";
import { Payment } from "../payment.entity.js";
import { PaymentResponse, toPaymentResponse } from "./payment-response.dto.js";

export interface ConfirmationResponse {
    reservation: ReservationResponse;
    payment: PaymentResponse;
}

export function toConfirmationResponse(
    reservation: Reservation,
    payment: Payment,
): ConfirmationResponse {
    return {
        reservation: toReservationResponse(reservation),
        payment: toPaymentResponse(payment),
    };
}
