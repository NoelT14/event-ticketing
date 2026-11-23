import { registerAs } from '@nestjs/config';
import { NodeEnv } from './env.validation.js';
import { requiredEnv } from './required-env.js';

/**
 * Application-level settings, namespaced so feature modules inject a typed
 * slice (`ConfigType<typeof appConfig>`) instead of reaching for raw variable
 * names. Renaming an environment variable then touches one file.
 */
export const appConfig = registerAs('app', () => ({
  nodeEnv: requiredEnv('NODE_ENV') as NodeEnv,
  port: Number(requiredEnv('PORT')),
  isProduction: requiredEnv('NODE_ENV') === NodeEnv.Production,
  startingCredits: Number(requiredEnv('STARTING_CREDITS')),
  reservationTtlMinutes: Number(requiredEnv('RESERVATION_TTL_MINUTES')),
  // Unset: X-Forwarded-For is ignored and req.ip is the socket address, as in development.
  trustProxy: process.env.TRUST_PROXY ?? '',
}));
