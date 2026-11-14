import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import {
  GenericContainer,
  type StartedTestContainer,
  Wait,
} from 'testcontainers';
import type { TestProject } from 'vitest/node';
import { migrator } from './support/database.js';

declare module 'vitest' {
  export interface ProvidedContext {
    testEnv: Record<string, string>;
  }
}

// Same images as compose.yaml; bump them together.
const POSTGRES_IMAGE = 'postgres:17';
const REDIS_IMAGE = 'redis:8-alpine';
const KAFKA_IMAGE = 'apache/kafka:4.3.2';
const MAILPIT_IMAGE = 'axllent/mailpit:v1.31.4';

const HOST = '127.0.0.1';
const POSTGRES_USER = 'ticketing';
const POSTGRES_DB = 'ticketing_test';

// Every validated variable that is neither an address nor a secret, as in .env.example.
const SETTINGS: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  DB_POOL_MAX: '10',
  DB_LOGGING: 'false',
  STARTING_CREDITS: '100',
  RESERVATION_TTL_MINUTES: '15',
  JWT_ACCESS_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '7',
  CACHE_TTL_SECONDS: '30',
  CACHE_DETAIL_TTL_SECONDS: '10',
  CACHE_MISSING_TTL_SECONDS: '10',
  RATE_LIMIT_WINDOW_SECONDS: '60',
  RATE_LIMIT_MAX: '120',
  RATE_LIMIT_AUTH_MAX: '10',
  MAIL_FROM: 'no-reply@event-ticketing.local',
  FRONTEND_URL: 'http://localhost:5173',
  PASSWORD_RESET_TTL_MINUTES: '30',
};

// Milliseconds.
const HEALTH = { interval: 1000, timeout: 3000, retries: 60 };

// Kafka must advertise its host port, so the port is chosen before it starts.
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();

    server.once('error', reject);
    server.listen(0, HOST, () => {
      const address = server.address();

      server.close(() => {
        if (address === null || typeof address === 'string') {
          reject(new Error('No TCP port was assigned'));
        } else {
          resolvePort(address.port);
        }
      });
    });
  });
}

function startPostgres(password: string): Promise<StartedTestContainer> {
  return (
    new GenericContainer(POSTGRES_IMAGE)
      .withEnvironment({
        POSTGRES_USER,
        POSTGRES_PASSWORD: password,
        POSTGRES_DB,
      })
      .withExposedPorts(5432)
      // Over TCP: the image's init server listens on the socket only, then restarts.
      .withHealthCheck({
        test: [
          'CMD-SHELL',
          `pg_isready -h 127.0.0.1 -U ${POSTGRES_USER} -d ${POSTGRES_DB}`,
        ],
        ...HEALTH,
      })
      .withWaitStrategy(Wait.forHealthCheck())
      .start()
  );
}

function startRedis(): Promise<StartedTestContainer> {
  return new GenericContainer(REDIS_IMAGE)
    .withCommand([
      'redis-server',
      '--maxmemory',
      '256mb',
      '--maxmemory-policy',
      'noeviction',
    ])
    .withExposedPorts(6379)
    .withHealthCheck({ test: ['CMD', 'redis-cli', 'ping'], ...HEALTH })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
}

function startKafka(hostPort: number): Promise<StartedTestContainer> {
  return (
    new GenericContainer(KAFKA_IMAGE)
      .withEnvironment({
        KAFKA_NODE_ID: '1',
        KAFKA_PROCESS_ROLES: 'broker,controller',
        KAFKA_LISTENERS: 'PLAINTEXT://:9092,CONTROLLER://:9093',
        KAFKA_ADVERTISED_LISTENERS: `PLAINTEXT://${HOST}:${hostPort}`,
        KAFKA_CONTROLLER_LISTENER_NAMES: 'CONTROLLER',
        KAFKA_LISTENER_SECURITY_PROTOCOL_MAP:
          'CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT',
        KAFKA_CONTROLLER_QUORUM_VOTERS: '1@localhost:9093',
        KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: '1',
        KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: '1',
        KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: '1',
        KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: '0',
        KAFKA_AUTO_CREATE_TOPICS_ENABLE: 'false',
      })
      .withExposedPorts({ container: 9092, host: hostPort })
      // Not compose's health check: it follows the advertised address, which only the host can reach.
      .withWaitStrategy(Wait.forLogMessage(/Kafka Server started/))
      .start()
  );
}

function startMailpit(): Promise<StartedTestContainer> {
  return new GenericContainer(MAILPIT_IMAGE)
    .withExposedPorts(1025, 8025)
    .withHealthCheck({ test: ['CMD', '/mailpit', 'readyz'], ...HEALTH })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
}

async function migrate(port: number, password: string): Promise<void> {
  const db = migrator({
    host: HOST,
    port,
    user: POSTGRES_USER,
    password,
    database: POSTGRES_DB,
  });

  try {
    await db.migrate.latest();
  } finally {
    await db.destroy();
  }
}

export default async function setup({
  provide,
}: TestProject): Promise<() => Promise<void>> {
  const postgresPassword = randomBytes(16).toString('hex');
  const kafkaPort = await freePort();

  const [postgres, redis, kafka, mailpit] = await Promise.all([
    startPostgres(postgresPassword),
    startRedis(),
    startKafka(kafkaPort),
    startMailpit(),
  ]);

  const postgresPort = postgres.getMappedPort(5432);

  await migrate(postgresPort, postgresPassword);

  provide('testEnv', {
    ...SETTINGS,
    JWT_SECRET: randomBytes(48).toString('base64url'),
    POSTGRES_HOST: HOST,
    POSTGRES_PORT: String(postgresPort),
    POSTGRES_USER,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB,
    REDIS_HOST: HOST,
    REDIS_PORT: String(redis.getMappedPort(6379)),
    KAFKA_BROKERS: `${HOST}:${kafkaPort}`,
    SMTP_HOST: HOST,
    SMTP_PORT: String(mailpit.getMappedPort(1025)),
    MAILPIT_UI_PORT: String(mailpit.getMappedPort(8025)),
  });

  return async () => {
    await Promise.all(
      [postgres, redis, kafka, mailpit].map((container) => container.stop()),
    );
  };
}
