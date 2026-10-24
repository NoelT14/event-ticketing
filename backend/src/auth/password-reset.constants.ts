export const PASSWORD_RESET_QUEUE = 'password-reset';
export const SEND_RESET_LINK = 'send-reset-link';

// One email per address per minute, however many clients ask.
export const RESET_EMAIL_COOLDOWN_MS = 60_000;
export const QUEUE_ADD_TIMEOUT_MS = 1000;

export interface PasswordResetJob {
  email: string;
}
