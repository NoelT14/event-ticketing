import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const authConfig = registerAs('auth', () => ({
  jwtSecret: requiredEnv('JWT_SECRET'),
  accessTtlSeconds: Number(requiredEnv('JWT_ACCESS_TTL_SECONDS')),
  refreshTtlDays: Number(requiredEnv('REFRESH_TOKEN_TTL_DAYS')),
  passwordResetTtlMinutes: Number(requiredEnv('PASSWORD_RESET_TTL_MINUTES')),
}));
