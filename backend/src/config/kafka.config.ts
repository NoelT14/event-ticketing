import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const kafkaConfig = registerAs('kafka', () => ({
  brokers: requiredEnv('KAFKA_BROKERS')
    .split(',')
    .map((broker) => broker.trim()),
  // Only the worker's modules use Kafka since Phase 10.
  clientId: 'event-ticketing-worker',
  // Prefixes every topic and group. Empty in the app; each e2e test app gets its own.
  namespace: '',
}));
