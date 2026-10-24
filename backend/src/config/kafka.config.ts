import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const kafkaConfig = registerAs('kafka', () => ({
  brokers: requiredEnv('KAFKA_BROKERS')
    .split(',')
    .map((broker) => broker.trim()),
  clientId: 'event-ticketing-api',
  // Prefixes every topic and group. Empty in the app; each e2e test app gets its own.
  namespace: '',
}));
