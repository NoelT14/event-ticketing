import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const mailConfig = registerAs('mail', () => ({
  smtpHost: requiredEnv('SMTP_HOST'),
  smtpPort: Number(requiredEnv('SMTP_PORT')),
  from: requiredEnv('MAIL_FROM'),
  frontendUrl: requiredEnv('FRONTEND_URL'),
}));
