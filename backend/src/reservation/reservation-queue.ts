export const RESERVATION_QUEUE = 'reservations';
export const EXPIRE_RESERVATION = 'expire-reservation';

export const SWEEP_EXPIRED = 'sweep-expired';
export const EXPIRY_PRIORITY = 1;
export const SWEEP_PRIORITY = 5;

export interface ExpireReservationJob {
  reservationId: string;
}
