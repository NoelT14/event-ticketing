import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

/**
 * Discrete connection fields rather than a single DATABASE_URL: Docker Compose
 * already needs the individual values, so a URL would duplicate them and let
 * the two drift apart.
 */
export const databaseConfig = registerAs('database', () => ({
  host: requiredEnv('POSTGRES_HOST'),
  port: Number(requiredEnv('POSTGRES_PORT')),
  username: requiredEnv('POSTGRES_USER'),
  password: requiredEnv('POSTGRES_PASSWORD'),
  database: requiredEnv('POSTGRES_DB'),
  poolMax: Number(requiredEnv('DB_POOL_MAX')),
  logging: requiredEnv('DB_LOGGING') === 'true',
}));
