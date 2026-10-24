# Faza 8 — Kafka dhe konceptet e sistemeve të shpërndara

Kodi i çdo fajli të fazës, siç është në burim (2026-10-24).

## 1. `backend/package.json`, varësitë e shtuara

```json
"@confluentinc/kafka-javascript": "^1.11.0",
```

## 2. `compose.yaml`

```yaml
# Development infrastructure only.
# The NestJS backend and React frontend run on the host, not in containers,
# until Phase 10. See docs/PROJECT_SPEC.md.
name: event-ticketing

services:
  postgres:
    # Pinned major version. A major bump changes the on-disk format and the
    # named volume below would refuse to start. Debian-based, not Alpine:
    # glibc collation must match what production will use, because collation
    # decides index ordering and ORDER BY results.
    image: postgres:17
    container_name: event-ticketing-postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    ports:
      # Bound to loopback. Without the 127.0.0.1 prefix Docker publishes on
      # 0.0.0.0 and the database is reachable from the whole local network.
      - "127.0.0.1:${POSTGRES_PORT}:5432"
    volumes:
      # Named volume, not a bind mount: bind-mounting the Postgres data
      # directory on Windows causes permission and fsync failures.
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      # $$ escapes the $ so the container's shell expands it, not Compose.
      test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}"]
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 10s

  redis:
    image: redis:8-alpine
    container_name: event-ticketing-redis
    restart: unless-stopped
    command: >
      redis-server
      --maxmemory 256mb
      --maxmemory-policy noeviction
      --appendonly yes

    ports:
      - "127.0.0.1:${REDIS_PORT}:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

  kafka:
    # KRaft: the broker is its own controller, no ZooKeeper. Built for amd64 and arm64.
    image: apache/kafka:4.3.2
    container_name: event-ticketing-kafka
    restart: unless-stopped
    environment:
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: broker,controller
      KAFKA_LISTENERS: PLAINTEXT://:9092,CONTROLLER://:9093
      # The backend runs on the host, so clients are sent back to loopback.
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://127.0.0.1:${KAFKA_PORT}
      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
      KAFKA_CONTROLLER_QUORUM_VOTERS: 1@localhost:9093
      # One broker, so every internal topic has one replica.
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1
      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0
      # The application creates its topics; a typo must not create a new one.
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: "false"
      KAFKA_LOG_DIRS: /var/lib/kafka/data
    ports:
      - "127.0.0.1:${KAFKA_PORT}:9092"
    volumes:
      - kafka_data:/var/lib/kafka/data
    healthcheck:
      test: ["CMD-SHELL", "/opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092 > /dev/null 2>&1"]
      interval: 10s
      timeout: 10s
      retries: 10
      start_period: 20s

volumes:
  postgres_data:
  redis_data:
  kafka_data:
```

## 3. `.env.example`

```bash
# Copy to .env and adjust. .env is gitignored and must never be committed.
# This single file is the source of truth for both Docker Compose and the
# backend, so the database credentials cannot drift between them.

# Postgres. POSTGRES_HOST is used by the backend only; Compose ignores it.
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_USER=ticketing
POSTGRES_PASSWORD=change_me_locally
POSTGRES_DB=ticketing

# Backend
NODE_ENV=development
PORT=3000
DB_POOL_MAX=10
DB_LOGGING=false

# Credits granted to every new account at registration. Validated at boot.
STARTING_CREDITS=100

# How long a PENDING reservation holds inventory before Phase 6 expires it.
RESERVATION_TTL_MINUTES=15

# Redis. Cache and job queue share one instance; see PHASE_5.md section 10.
REDIS_HOST=localhost
REDIS_PORT=6379

# Kafka. KAFKA_PORT is used by Compose only; the backend reads KAFKA_BROKERS.
KAFKA_PORT=9092
KAFKA_BROKERS=127.0.0.1:9092

# Cache. Short on purpose: the detail page carries live inventory.
CACHE_TTL_SECONDS=30
CACHE_DETAIL_TTL_SECONDS=10
CACHE_MISSING_TTL_SECONDS=10

# Rate limiting.
RATE_LIMIT_WINDOW_SECONDS=60
RATE_LIMIT_MAX=120
RATE_LIMIT_AUTH_MAX=10

# Auth
# Generate with:
#   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
JWT_SECRET=replace_me_with_a_generated_value_at_least_32_chars
JWT_ACCESS_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=7

# Seed script only (npm run seed:admin). NOT read by the API, and
# deliberately not validated at boot: the app must not refuse to start
# without credentials it never uses.
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=replace_me_at_least_12_chars
```

## 4. `backend/src/config/env.validation.ts`

```ts
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

/**
 * The shape of every environment variable this application requires.
 *
 * Conversion is explicit on purpose. Environment values are always strings, and
 * class-transformer's implicit conversion is surprising: `Boolean('false')` is
 * `true`, which would silently invert every boolean flag. Numbers use
 * `@Type(() => Number)`, booleans use an explicit `@Transform`.
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  POSTGRES_PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_USER: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_PASSWORD: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_DB: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  DB_POOL_MAX: number;

  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  DB_LOGGING: boolean;

  @IsString()
  @MinLength(32)
  JWT_SECRET: string;

  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(3600)
  JWT_ACCESS_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  REFRESH_TOKEN_TTL_DAYS: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  STARTING_CREDITS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  RESERVATION_TTL_MINUTES: number;

  @IsString()
  @IsNotEmpty()
  REDIS_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_DETAIL_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_MISSING_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  RATE_LIMIT_WINDOW_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_MAX: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_AUTH_MAX: number;

  // Comma-separated host:port list.
  @IsString()
  @IsNotEmpty()
  KAFKA_BROKERS: string;
}

/**
 * Runs at boot, before anything else is constructed. Failing here is the point:
 * a missing or malformed variable should stop the process immediately, not
 * surface later as a confusing runtime error on the first request that needs it.
 */
export function validateEnv(
  raw: Record<string, unknown>,
): EnvironmentVariables {
  const parsed = plainToInstance(EnvironmentVariables, raw);
  const errors = validateSync(parsed, { skipMissingProperties: false });

  if (errors.length > 0) {
    const report = errors
      .map((error) => {
        const constraints = Object.values(error.constraints ?? {}).join('; ');
        return `  ${error.property}: ${constraints}`;
      })
      .join('\n');

    throw new Error(`Invalid environment configuration:\n${report}`);
  }

  return parsed;
}
```

## 5. `backend/src/config/kafka.config.ts`

```ts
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
```

## 6. `backend/db/migrations/20261024120000_add_version_to_outbox.cjs`

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  // Every row written before this migration has the v1 shape.
  await knex.schema.alterTable('outbox', (table) => {
    table.integer('version').notNullable().defaultTo(1);
  });

  await knex.raw(`
    ALTER TABLE outbox
      ADD CONSTRAINT outbox_version_positive
      CHECK (version >= 1)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('ALTER TABLE outbox DROP CONSTRAINT outbox_version_positive');

  await knex.schema.alterTable('outbox', (table) => {
    table.dropColumn('version');
  });
};
```

## 7. `backend/db/migrations/20261024120100_create_inbox.cjs`

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('inbox', (table) => {
    table.text('consumer').notNullable();
    table.uuid('event_id').notNullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    // The constraint a consumer catches to recognise a redelivery.
    table.primary(['consumer', 'event_id'], { constraintName: 'inbox_pkey' });
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.schema.dropTable('inbox');
};
```

## 8. `backend/db/migrations/20261024120200_create_ticket_type_sales.cjs`

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('ticket_type_sales', (table) => {
    // No foreign key: a projection is derived data and must not block what it counts.
    table.uuid('ticket_type_id').primary();

    table.integer('tickets_sold').notNullable().defaultTo(0);
    table.integer('credits_earned').notNullable().defaultTo(0);

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
  });

  await knex.raw(`
    ALTER TABLE ticket_type_sales
      ADD CONSTRAINT ticket_type_sales_non_negative
      CHECK (tickets_sold >= 0 AND credits_earned >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE ticket_type_sales DROP CONSTRAINT ticket_type_sales_non_negative',
  );

  await knex.schema.dropTable('ticket_type_sales');
};
```

## 9. `backend/src/kafka/kafka.constants.ts`

```ts
export const EVENTS_TOPIC = 'reservation-events';
export const DEAD_LETTER_TOPIC = 'reservation-events.dlq';

// Keyed by aggregate id: one reservation's events always share a partition, so they stay in order.
export const EVENTS_PARTITIONS = 3;

// A send gives up after this instead of librdkafka's five minutes.
export const DELIVERY_TIMEOUT_MS = 10_000;

export const CONSUMER_MAX_ATTEMPTS = 3;
export const CONSUMER_BACKOFF_MS = 500;
```

## 10. `backend/src/kafka/kafka.service.ts`

```ts
import confluent, { type KafkaJS } from '@confluentinc/kafka-javascript';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { kafkaConfig } from '../config/kafka.config.js';
import {
  DEAD_LETTER_TOPIC,
  DELIVERY_TIMEOUT_MS,
  EVENTS_PARTITIONS,
  EVENTS_TOPIC,
} from './kafka.constants.js';

@Injectable()
export class KafkaService implements OnModuleInit, OnApplicationShutdown {
  readonly eventsTopic: string;
  readonly deadLetterTopic: string;

  private readonly logger = new Logger(KafkaService.name);
  private readonly kafka: KafkaJS.Kafka;
  private readonly producer: KafkaJS.Producer;
  private connecting: Promise<void> | undefined;

  constructor(
    @Inject(kafkaConfig.KEY)
    private readonly config: ConfigType<typeof kafkaConfig>,
  ) {
    this.eventsTopic = `${config.namespace}${EVENTS_TOPIC}`;
    this.deadLetterTopic = `${config.namespace}${DEAD_LETTER_TOPIC}`;

    this.kafka = new confluent.KafkaJS.Kafka({
      kafkaJS: {
        brokers: config.brokers,
        clientId: config.clientId,
        logLevel: confluent.KafkaJS.logLevel.WARN,
      },
    });

    // Idempotent, acknowledged by every in-sync replica: a retried send cannot write twice.
    this.producer = this.kafka.producer({
      'message.timeout.ms': DELIVERY_TIMEOUT_MS,
      kafkaJS: { idempotent: true, acks: -1 },
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureTopics();
      await this.connectProducer();
    } catch (error) {
      // Kafka down must not stop the API booting: events wait in the outbox.
      this.logger.error(
        'Kafka unavailable at boot',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // After every onModuleDestroy, so consumers can still dead-letter their last message.
  async onApplicationShutdown(): Promise<void> {
    if (this.connecting !== undefined) {
      this.connecting = undefined;
      await this.producer.disconnect();
    }
  }

  async publish(topic: string, message: KafkaJS.Message): Promise<void> {
    await this.connectProducer();
    await this.producer.send({ topic, messages: [message] });
  }

  consumer(groupName: string): KafkaJS.Consumer {
    return this.kafka.consumer({
      kafkaJS: {
        groupId: `${this.config.namespace}${groupName}`,
        // A new group starts at the first message, so nothing published before it is missed.
        fromBeginning: true,
        // Committed by hand after each message: at-least-once.
        autoCommit: false,
      },
    });
  }

  private connectProducer(): Promise<void> {
    this.connecting ??= this.producer.connect().catch((error: unknown) => {
      this.connecting = undefined;
      throw error;
    });

    return this.connecting;
  }

  private async ensureTopics(): Promise<void> {
    const admin = this.kafka.admin();

    await admin.connect();

    try {
      // Resolves false when they already exist, so this runs on every boot.
      await admin.createTopics({
        topics: [
          {
            topic: this.eventsTopic,
            numPartitions: EVENTS_PARTITIONS,
            replicationFactor: 1,
          },
          {
            topic: this.deadLetterTopic,
            numPartitions: 1,
            replicationFactor: 1,
          },
        ],
      });
    } finally {
      await admin.disconnect();
    }
  }
}
```

## 11. `backend/src/kafka/event-envelope.ts`

```ts
import { plainToInstance } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsString,
  IsUUID,
  Min,
  validateSync,
} from 'class-validator';

export interface EventEnvelope {
  eventId: string;
  eventType: string;
  version: number;
  occurredAt: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

// A message no retry can fix: it goes straight to the dead-letter topic.
export class PoisonMessageError extends Error {}

class EventEnvelopeSchema implements EventEnvelope {
  @IsUUID()
  eventId: string;

  @IsString()
  @IsNotEmpty()
  eventType: string;

  @IsInt()
  @Min(1)
  version: number;

  @IsISO8601()
  occurredAt: string;

  @IsUUID()
  aggregateId: string;

  @IsObject()
  payload: Record<string, unknown>;
}

export function parseEnvelope(value: Buffer | null): EventEnvelope {
  if (value === null) {
    throw new PoisonMessageError('Message has no value');
  }

  let raw: unknown;

  try {
    raw = JSON.parse(value.toString('utf8'));
  } catch {
    throw new PoisonMessageError('Message is not JSON');
  }

  return validated(EventEnvelopeSchema, raw);
}

export function validatePayload<T extends object>(
  envelope: EventEnvelope,
  schema: new () => T,
): T {
  return validated(schema, envelope.payload);
}

export function unsupportedVersion(
  envelope: EventEnvelope,
): PoisonMessageError {
  return new PoisonMessageError(
    `${envelope.eventType} v${String(envelope.version)} is not supported`,
  );
}

function validated<T extends object>(schema: new () => T, raw: unknown): T {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new PoisonMessageError(`${schema.name} expects an object`);
  }

  const instance = plainToInstance(schema, raw);
  // Unknown fields are dropped, not rejected: a newer producer may add some.
  const errors = validateSync(instance, { whitelist: true });

  if (errors.length > 0) {
    throw new PoisonMessageError(
      `Invalid ${schema.name}: ${errors.map((error) => error.property).join(', ')}`,
    );
  }

  return instance;
}
```

## 12. `backend/src/kafka/kafka-event-consumer.ts`

```ts
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import {
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  type EventEnvelope,
  parseEnvelope,
  PoisonMessageError,
} from './event-envelope.js';
import {
  CONSUMER_BACKOFF_MS,
  CONSUMER_MAX_ATTEMPTS,
} from './kafka.constants.js';
import type { KafkaService } from './kafka.service.js';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// One subclass is one consumer group: it reads every event and handles the ones it wants.
export abstract class KafkaEventConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  protected abstract readonly groupName: string;
  protected readonly logger = new Logger(this.constructor.name);
  private consumer: KafkaJS.Consumer | undefined;

  constructor(protected readonly kafka: KafkaService) {}

  // Throw PoisonMessageError for what no retry can fix; anything else is retried.
  abstract handle(envelope: EventEnvelope): Promise<void>;

  async onApplicationBootstrap(): Promise<void> {
    const consumer = this.kafka.consumer(this.groupName);

    try {
      await consumer.connect();
      await consumer.subscribe({ topics: [this.kafka.eventsTopic] });
      await consumer.run({
        eachMessage: (payload) => this.process(consumer, payload),
      });
      this.consumer = consumer;
    } catch (error) {
      // As with Redis, Kafka down must not stop the API; this group waits for a restart.
      this.logger.error(
        `${this.groupName} could not start`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // Lets the message in hand finish and commit before the process exits.
  async onModuleDestroy(): Promise<void> {
    await this.consumer?.disconnect();
  }

  // Never throws for a bad message: an exception here makes the client redeliver it forever.
  private async process(
    consumer: KafkaJS.Consumer,
    { topic, partition, message }: KafkaJS.EachMessagePayload,
  ): Promise<void> {
    try {
      await this.handleWithRetries(parseEnvelope(message.value));
    } catch (error: unknown) {
      await this.deadLetter(topic, partition, message, error);
    }

    // After handling or dead-lettering, never before: at-least-once.
    await consumer.commitOffsets([
      { topic, partition, offset: (BigInt(message.offset) + 1n).toString() },
    ]);
  }

  // Retries in place, so the partition behind this message waits and keeps its order.
  private async handleWithRetries(envelope: EventEnvelope): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.handle(envelope);
        return;
      } catch (error: unknown) {
        if (
          error instanceof PoisonMessageError ||
          attempt >= CONSUMER_MAX_ATTEMPTS
        ) {
          throw error;
        }

        this.logger.warn(
          `${this.groupName} attempt ${String(attempt)} failed for ${envelope.eventId}: ${describe(error)}`,
        );
        await sleep(CONSUMER_BACKOFF_MS * 2 ** (attempt - 1));
      }
    }
  }

  private async deadLetter(
    topic: string,
    partition: number,
    message: KafkaJS.KafkaMessage,
    error: unknown,
  ): Promise<void> {
    this.logger.error(
      `${this.groupName} dead-lettered ${topic}/${String(partition)}@${message.offset}: ${describe(error)}`,
    );

    // The original bytes, untouched, plus where they came from and why they failed.
    await this.kafka.publish(this.kafka.deadLetterTopic, {
      key: message.key,
      value: message.value,
      headers: {
        'x-original-topic': topic,
        'x-original-partition': String(partition),
        'x-original-offset': message.offset,
        'x-consumer-group': this.groupName,
        'x-error': describe(error),
      },
    });
  }
}
```

## 13. `backend/src/kafka/inbox-entry.entity.ts`

```ts
import {
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

// One row per message a consumer has applied; the key turns a redelivery into a no-op.
@Entity('inbox')
export class InboxEntry {
  @PrimaryColumn({ type: 'text' })
  consumer: string;

  @PrimaryColumn({ type: 'uuid' })
  eventId: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 14. `backend/src/kafka/kafka.module.ts`

```ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { kafkaConfig } from '../config/kafka.config.js';
import { KafkaService } from './kafka.service.js';

@Module({
  imports: [ConfigModule.forFeature(kafkaConfig)],
  providers: [KafkaService],
  exports: [KafkaService],
})
export class KafkaModule {}
```

## 15. `backend/src/outbox/domain-events.ts`

```ts
export const DomainEvent = {
  ReservationCreated: 'reservation.created',
  ReservationExpired: 'reservation.expired',
  PaymentCompleted: 'payment.completed',
} as const;

// Ids and facts, never entities: a serialized entity ties the event to the schema.
export type ReservationCreatedPayload = {
  reservationId: string;
  ticketTypeId: string;
  userId: string;
  quantity: number;
  expiresAt: string;
};

export type ReservationExpiredPayload = {
  reservationId: string;
  ticketTypeId: string;
  quantity: number;
};

// v2 added ticketTypeId and quantity, which the sales projection needs.
export type PaymentCompletedPayload = {
  paymentId: string;
  reservationId: string;
  userId: string;
  ticketTypeId: string;
  quantity: number;
  amountCredits: number;
};

export type DomainEventPayloads = {
  [DomainEvent.ReservationCreated]: ReservationCreatedPayload;
  [DomainEvent.ReservationExpired]: ReservationExpiredPayload;
  [DomainEvent.PaymentCompleted]: PaymentCompletedPayload;
};

export type DomainEventName = keyof DomainEventPayloads;

// Written with every event. Bump it whenever a payload changes shape.
export const DomainEventVersion: { readonly [E in DomainEventName]: number } = {
  [DomainEvent.ReservationCreated]: 1,
  [DomainEvent.ReservationExpired]: 1,
  [DomainEvent.PaymentCompleted]: 2,
};

// One payment per reservation, so all three share its aggregate and its order.
export type AggregateType = 'reservation';
```

## 16. `backend/src/outbox/event-schemas.ts`

```ts
import { IsInt, IsISO8601, IsUUID, Min } from 'class-validator';

// What a consumer accepts, one class per event version it understands.

export class ReservationCreatedV1 {
  @IsUUID()
  reservationId: string;

  @IsUUID()
  ticketTypeId: string;

  @IsUUID()
  userId: string;

  @IsInt()
  @Min(1)
  quantity: number;

  @IsISO8601()
  expiresAt: string;
}

export class PaymentCompletedV1 {
  @IsUUID()
  paymentId: string;

  @IsUUID()
  reservationId: string;

  @IsUUID()
  userId: string;

  @IsInt()
  @Min(1)
  amountCredits: number;
}

// Additive over v1: a v1 reader would still accept a v2 message.
export class PaymentCompletedV2 extends PaymentCompletedV1 {
  @IsUUID()
  ticketTypeId: string;

  @IsInt()
  @Min(1)
  quantity: number;
}
```

## 17. `backend/src/outbox/outbox-event.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('outbox')
export class OutboxEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text' })
  aggregateType: string;

  @Column({ type: 'uuid' })
  aggregateId: string;

  @Column({ type: 'text' })
  eventType: string;

  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  @Column({ type: 'int', default: 1 })
  version: number;

  // Identity column: Postgres assigns it, and pg returns bigint as a string.
  @Column({ type: 'bigint', insert: false, update: false })
  position: string;

  @Column({ type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 18. `backend/src/outbox/outbox.service.ts`

```ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import {
  type AggregateType,
  type DomainEventName,
  type DomainEventPayloads,
  DomainEventVersion,
} from './domain-events.js';
import { OutboxEvent } from './outbox-event.entity.js';

const PUBLISHED_RETENTION_DAYS = 7;

@Injectable()
export class OutboxService {
  constructor(
    @InjectRepository(OutboxEvent)
    private readonly outboxRepo: Repository<OutboxEvent>,
  ) { }


  async record<E extends DomainEventName>(
    manager: EntityManager,
    event: {
      aggregateType: AggregateType;
      aggregateId: string;
      eventType: E;
      payload: DomainEventPayloads[E];
    },
  ): Promise<void> {
    await manager.insert(OutboxEvent, {
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      eventType: event.eventType,
      payload: event.payload,
      version: DomainEventVersion[event.eventType],
    });
  }

  async purgePublished(): Promise<number> {
    const { affected } = await this.outboxRepo
      .createQueryBuilder()
      .delete()
      .from(OutboxEvent)
      .where('published_at < now() - make_interval(days => :days)', {
        days: PUBLISHED_RETENTION_DAYS,
      })
      .execute();

    return affected ?? 0;
  }
}
```

## 19. `backend/src/outbox/outbox.relay.ts`

```ts
import confluent, { type KafkaJS } from '@confluentinc/kafka-javascript';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import type { EventEnvelope } from '../kafka/event-envelope.js';
import { KafkaService } from '../kafka/kafka.service.js';
import { OutboxEvent } from './outbox-event.entity.js';

const BATCH_SIZE = 50;
const LEASE_SECONDS = 30;
// Past this, a row stays in the table for diagnosis but leaves the hot path.
export const MAX_ATTEMPTS = 10;

const { ErrorCodes, KafkaJSError } = confluent.KafkaJS;

// Kafka refused this message itself; anything else is the broker, and counts against no row.
const MESSAGE_ERRORS = new Set<number>([
  ErrorCodes.ERR_MSG_SIZE_TOO_LARGE,
  ErrorCodes.ERR_RECORD_LIST_TOO_LARGE,
  ErrorCodes.ERR_INVALID_MSG,
  ErrorCodes.ERR_INVALID_RECORD,
]);

function isMessageError(error: unknown): boolean {
  return error instanceof KafkaJSError && MESSAGE_ERRORS.has(error.code);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toMessage(row: OutboxEvent): KafkaJS.Message {
  const envelope: EventEnvelope = {
    eventId: row.id,
    eventType: row.eventType,
    version: row.version,
    occurredAt: row.createdAt.toISOString(),
    aggregateId: row.aggregateId,
    payload: row.payload,
  };

  return {
    key: row.aggregateId,
    value: JSON.stringify(envelope),
    headers: {
      'event-type': row.eventType,
      'event-version': String(row.version),
    },
  };
}

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(OutboxEvent)
    private readonly outboxRepo: Repository<OutboxEvent>,
    private readonly kafka: KafkaService,
  ) { }

  async publishBatch(limit = BATCH_SIZE): Promise<number> {
    const claimed = await this.claim(limit);
    // A failed event holds back the later events of its aggregate, so order survives a retry.
    const blocked = new Set<string>();
    let published = 0;

    for (const [index, row] of claimed.entries()) {
      const aggregate = `${row.aggregateType}:${row.aggregateId}`;

      if (blocked.has(aggregate)) {
        await this.release([row]);
        continue;
      }

      try {
        await this.kafka.publish(this.kafka.eventsTopic, toMessage(row));
        await this.outboxRepo.update(
          { id: row.id },
          { publishedAt: () => 'now()', lockedUntil: null },
        );
        published += 1;
      } catch (error: unknown) {
        if (!isMessageError(error)) {
          // A broker outage would otherwise spend every row's attempts and quarantine good events.
          await this.release(claimed.slice(index));
          this.logger.warn(
            `Kafka unavailable, ${String(claimed.length - index)} events wait for the next pass: ${describe(error)}`,
          );
          return published;
        }

        blocked.add(aggregate);
        await this.outboxRepo.update(
          { id: row.id },
          {
            attempts: () => 'attempts + 1',
            lastError: describe(error),
            lockedUntil: null,
          },
        );
        this.logger.error(
          `Outbox ${row.id} (${row.eventType}) refused on attempt ${String(row.attempts + 1)}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return published;
  }

  private async release(rows: OutboxEvent[]): Promise<void> {
    await this.outboxRepo.update(
      { id: In(rows.map((row) => row.id)) },
      { lockedUntil: null },
    );
  }

  // Short transaction: SKIP LOCKED splits rows between relays, the lease keeps them split after commit.
  private claim(limit: number): Promise<OutboxEvent[]> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager
        .createQueryBuilder(OutboxEvent, 'outbox')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where('outbox.published_at IS NULL')
        .andWhere('outbox.attempts < :maxAttempts', {
          maxAttempts: MAX_ATTEMPTS,
        })
        .andWhere(
          '(outbox.locked_until IS NULL OR outbox.locked_until < now())',
        )
        .orderBy('outbox.position', 'ASC')
        .limit(limit)
        .getMany();

      if (rows.length > 0) {
        await manager
          .createQueryBuilder()
          .update(OutboxEvent)
          .set({ lockedUntil: () => 'now() + make_interval(secs => :lease)' })
          .setParameter('lease', LEASE_SECONDS)
          .whereInIds(rows.map((row) => row.id))
          .execute();
      }

      return rows;
    });
  }
}
```

## 20. `backend/src/outbox/outbox.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KafkaModule } from '../kafka/kafka.module.js';
import { OutboxEvent } from './outbox-event.entity.js';
import { OUTBOX_QUEUE } from './outbox-queue.js';
import { OutboxProcessor } from './outbox.processor.js';
import { OutboxRelay } from './outbox.relay.js';
import { OutboxScheduler } from './outbox.scheduler.js';
import { OutboxService } from './outbox.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([OutboxEvent]),
    KafkaModule,
    BullModule.registerQueue({
      name: OUTBOX_QUEUE,
      defaultJobOptions: {
        // The next tick is the retry; a job every second must not pile up history.
        attempts: 1,
        removeOnComplete: { age: 60, count: 100 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    }),
  ],
  providers: [OutboxService, OutboxRelay, OutboxProcessor, OutboxScheduler],
  exports: [OutboxService],
})
export class OutboxModule {}
```

## 21. `backend/src/reservation/reservation-expiry.consumer.ts`

```ts
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  type EventEnvelope,
  unsupportedVersion,
  validatePayload,
} from '../kafka/event-envelope.js';
import { KafkaEventConsumer } from '../kafka/kafka-event-consumer.js';
import { KafkaService } from '../kafka/kafka.service.js';
import { DomainEvent } from '../outbox/domain-events.js';
import { ReservationCreatedV1 } from '../outbox/event-schemas.js';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
} from './reservation-queue.js';

const QUEUE_ADD_TIMEOUT_MS = 1000;

@Injectable()
export class ReservationExpiryConsumer extends KafkaEventConsumer {
  protected readonly groupName = 'reservation-expiry';

  constructor(
    kafka: KafkaService,
    @InjectQueue(RESERVATION_QUEUE)
    private readonly expiryQueue: Queue,
  ) {
    super(kafka);
  }

  // Idempotent without an inbox: the deterministic jobId refuses a second job for one reservation.
  async handle(envelope: EventEnvelope): Promise<void> {
    if (envelope.eventType !== DomainEvent.ReservationCreated) {
      return;
    }

    if (envelope.version !== 1) {
      throw unsupportedVersion(envelope);
    }

    const payload = validatePayload(envelope, ReservationCreatedV1);
    let timer: NodeJS.Timeout | undefined;

    // ioredis holds commands while Redis is down, so add() alone never settles.
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`queue.add timed out after ${QUEUE_ADD_TIMEOUT_MS} ms`),
          ),
        QUEUE_ADD_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([
        this.expiryQueue.add(
          EXPIRE_RESERVATION,
          { reservationId: payload.reservationId },
          {
            jobId: `expire-${payload.reservationId}`,
            delay: Math.max(0, Date.parse(payload.expiresAt) - Date.now()),
            priority: EXPIRY_PRIORITY,
          },
        ),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
```

## 22. `backend/src/reservation/reservation.service.ts`

```ts
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, LessThanOrEqual } from 'typeorm';
import { appConfig } from '../config/app.config.js';
import { EventStatus } from '../event/events-status.js';
import { DomainEvent } from '../outbox/domain-events.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import type { CreateReservationDto } from './dto/reservation.dto.js';
import { Reservation } from './reservation.entity.js';
import { ReservationStatus } from './reservation-status.js';

const RESERVATION_NOT_FOUND = 'Reservation not found';
const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    @InjectRepository(Reservation)
    private readonly reservationsRepo: Repository<Reservation>,
    private readonly dataSource: DataSource,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
    private readonly outbox: OutboxService,
  ) {}

  async createForCaller(
    userId: string,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
      const ticketType = await manager.findOne(TicketType, {
        where: {
          id: dto.ticketTypeId,
          event: { status: EventStatus.Published },
        },
      });

      if (ticketType === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      // The guard lives in the WHERE, so Postgres decides under the row lock.
      // affected === 0 is the sold-out answer, not an error.
      const { affected } = await manager
        .createQueryBuilder()
        .update(TicketType)
        .set({ quantityAvailable: () => 'quantity_available - :quantity' })
        .where('id = :id')
        .andWhere('quantity_available >= :quantity')
        .setParameters({ id: ticketType.id, quantity: dto.quantity })
        .execute();

      if (affected === 0) {
        throw new ConflictException('Not enough tickets left');
      }

      const reservation = await manager.save(
        manager.create(Reservation, {
          userId,
          ticketTypeId: ticketType.id,
          quantity: dto.quantity,
          status: ReservationStatus.Pending,
          expiresAt: new Date(
            Date.now() +
              this.appConfiguration.reservationTtlMinutes * 60 * 1000,
          ),
        }),
      );

      // Same transaction: one commit decides the reservation and its event.
      await this.outbox.record(manager, {
        aggregateType: 'reservation',
        aggregateId: reservation.id,
        eventType: DomainEvent.ReservationCreated,
        payload: {
          reservationId: reservation.id,
          ticketTypeId: reservation.ticketTypeId,
          userId: reservation.userId,
          quantity: reservation.quantity,
          expiresAt: reservation.expiresAt.toISOString(),
        },
      });

      return reservation;
    });
  }

  async listForCaller(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<[Reservation[], number]> {
    return this.reservationsRepo.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC', id: 'ASC' },
      take: limit,
      skip: offset,
    });
  }

  async cancelForCaller(id: string, userId: string): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be cancelled',
        );
      }

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      reservation.status = ReservationStatus.Cancelled;

      return manager.save(reservation);
    });
  }

  async confirmForCaller(
    id: string,
    userId: string,
  ): Promise<{ reservation: Reservation; payment: Payment }> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be confirmed',
        );
      }

      if (reservation.expiresAt.getTime() <= Date.now()) {
        throw new ConflictException('Reservation has expired');
      }

      const ticketType = await manager.findOneByOrFail(TicketType, {
        id: reservation.ticketTypeId,
      });

      const amountCredits = ticketType.priceCredits * reservation.quantity;

      // Guarded and atomic: the form Phase 4 will give the inventory decrement.
      const { affected } = await manager
        .createQueryBuilder()
        .update(User)
        .set({ credits: () => 'credits - :amount' })
        .where('id = :userId')
        .andWhere('credits >= :amount')
        .setParameters({ userId, amount: amountCredits })
        .execute();

      if (affected === 0) {
        throw new ConflictException('Not enough credits');
      }

      const payment = await manager.save(
        manager.create(Payment, {
          reservationId: reservation.id,
          userId,
          amountCredits,
        }),
      );

      reservation.status = ReservationStatus.Confirmed;

      const confirmed = await manager.save(reservation);

      await this.outbox.record(manager, {
        aggregateType: 'reservation',
        aggregateId: reservation.id,
        eventType: DomainEvent.PaymentCompleted,
        payload: {
          paymentId: payment.id,
          reservationId: reservation.id,
          userId,
          ticketTypeId: reservation.ticketTypeId,
          quantity: reservation.quantity,
          amountCredits,
        },
      });

      return { reservation: confirmed, payment };
    });
  }

  async expireIfDue(id: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const { affected } = await manager
        .createQueryBuilder()
        .update(Reservation)
        .set({ status: ReservationStatus.Expired })
        .where('id = :id')
        .andWhere('status = :pending')
        .andWhere('expires_at <= now()')
        .setParameters({
          id,
          pending: ReservationStatus.Pending,
        })
        .execute();

      if (affected !== 1) {
        return false;
      }

      const reservation = await manager.findOneByOrFail(Reservation, {
        id,
      });

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      await this.outbox.record(manager, {
        aggregateType: 'reservation',
        aggregateId: reservation.id,
        eventType: DomainEvent.ReservationExpired,
        payload: {
          reservationId: reservation.id,
          ticketTypeId: reservation.ticketTypeId,
          quantity: reservation.quantity,
        },
      });

      return true;
    });
  }

  async sweepExpired(limit = 100): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('limit must be a positive integer');
    }

    const due = await this.reservationsRepo.find({
      where: {
        status: ReservationStatus.Pending,
        expiresAt: LessThanOrEqual(new Date()),
      },
      select: { id: true },
      order: { expiresAt: 'ASC', id: 'ASC' },
      take: limit,
    });

    let expired = 0;

    for (const reservation of due) {
      try {
        if (await this.expireIfDue(reservation.id)) {
          expired += 1;
        }
      } catch (error: unknown) {
        // One bad row must not stop the batch; the next sweep retries it.
        this.logger.error(
          `Could not expire reservation ${reservation.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return expired;
  }
}
```

## 23. `backend/src/reservation/reservation.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import { Reservation } from './reservation.entity.js';
import { ReservationController } from './reservation.controller.js';
import { ReservationExpiryConsumer } from './reservation-expiry.consumer.js';
import { ReservationExpiryProcessor } from './reservation-expiry.processor.js';
import { ReservationExpiryScheduler } from './reservation-expiry.scheduler.js';
import { RESERVATION_QUEUE } from './reservation-queue.js';
import { ReservationService } from './reservation.service.js';

// No PaymentModule: nothing outside a confirmation writes the ledger, and a
// module with one entity and no routes would be a folder pretending to be a
// boundary.
@Module({
  imports: [
    TypeOrmModule.forFeature([Reservation, TicketType, Payment, User]),
    ConfigModule.forFeature(appConfig),
    AuthModule,
    OutboxModule,
    KafkaModule,

    // Five attempts with exponential backoff covers about 30 seconds of
    // transient failure: enough for a database restart, short of a real defect.
    BullModule.registerQueue({
      name: RESERVATION_QUEUE,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 1000 },
        // Failures outlive successes: a failed job is the only one worth
        // reading afterwards.
        removeOnFail: { age: 86400 },
      },
    }),
  ],
  controllers: [ReservationController],
  providers: [
    ReservationService,
    ReservationExpiryProcessor,
    ReservationExpiryScheduler,
    ReservationExpiryConsumer,
  ],
  exports: [ReservationService],
})
export class ReservationModule {}
```

## 24. `backend/src/sales/ticket-type-sales.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('ticket_type_sales')
export class TicketTypeSales {
  @PrimaryColumn({ type: 'uuid' })
  ticketTypeId: string;

  @Column({ type: 'int', default: 0 })
  ticketsSold: number;

  @Column({ type: 'int', default: 0 })
  creditsEarned: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 25. `backend/src/sales/ticket-sales.projector.ts`

```ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { isUniqueViolation } from '../database/postgres-error.js';
import {
  type EventEnvelope,
  PoisonMessageError,
  unsupportedVersion,
  validatePayload,
} from '../kafka/event-envelope.js';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaEventConsumer } from '../kafka/kafka-event-consumer.js';
import { KafkaService } from '../kafka/kafka.service.js';
import { DomainEvent } from '../outbox/domain-events.js';
import {
  PaymentCompletedV1,
  PaymentCompletedV2,
} from '../outbox/event-schemas.js';
import { Reservation } from '../reservation/reservation.entity.js';

interface Sale {
  ticketTypeId: string;
  quantity: number;
  amountCredits: number;
}

@Injectable()
export class TicketSalesProjector extends KafkaEventConsumer {
  protected readonly groupName = 'ticket-sales';

  constructor(
    kafka: KafkaService,
    private readonly dataSource: DataSource,
    @InjectRepository(Reservation)
    private readonly reservations: Repository<Reservation>,
  ) {
    super(kafka);
  }

  async handle(envelope: EventEnvelope): Promise<void> {
    if (envelope.eventType !== DomainEvent.PaymentCompleted) {
      return;
    }

    const sale = await this.toSale(envelope);

    try {
      // One transaction: the inbox row and the effect commit together or not at all.
      await this.dataSource.transaction(async (manager) => {
        await manager.insert(InboxEntry, {
          consumer: this.groupName,
          eventId: envelope.eventId,
        });

        // Raw SQL: an upsert that adds to the stored counts, which the query builder cannot express.
        await manager.query(
          `INSERT INTO ticket_type_sales (ticket_type_id, tickets_sold, credits_earned)
           VALUES ($1, $2, $3)
           ON CONFLICT (ticket_type_id) DO UPDATE
              SET tickets_sold = ticket_type_sales.tickets_sold + EXCLUDED.tickets_sold,
                  credits_earned = ticket_type_sales.credits_earned + EXCLUDED.credits_earned,
                  updated_at = now()`,
          [sale.ticketTypeId, sale.quantity, sale.amountCredits],
        );
      });
    } catch (error: unknown) {
      // Already applied: a redelivery, not a failure.
      if (isUniqueViolation(error, 'inbox_pkey')) {
        return;
      }

      throw error;
    }
  }

  // v2 carries what the projection needs; a v1 message is upcast from the reservation it names.
  private async toSale(envelope: EventEnvelope): Promise<Sale> {
    if (envelope.version === 2) {
      const payload = validatePayload(envelope, PaymentCompletedV2);

      return {
        ticketTypeId: payload.ticketTypeId,
        quantity: payload.quantity,
        amountCredits: payload.amountCredits,
      };
    }

    if (envelope.version === 1) {
      const payload = validatePayload(envelope, PaymentCompletedV1);
      const reservation = await this.reservations.findOneBy({
        id: payload.reservationId,
      });

      if (reservation === null) {
        throw new PoisonMessageError(
          `Reservation ${payload.reservationId} not found for a v1 payment`,
        );
      }

      return {
        ticketTypeId: reservation.ticketTypeId,
        quantity: reservation.quantity,
        amountCredits: payload.amountCredits,
      };
    }

    throw unsupportedVersion(envelope);
  }
}
```

## 26. `backend/src/sales/sales.module.ts`

```ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';
import { TicketSalesProjector } from './ticket-sales.projector.js';

// A read model fed from Kafka. Nothing reads it yet; its job here is the inbox.
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketTypeSales, InboxEntry, Reservation]),
    KafkaModule,
  ],
  providers: [TicketSalesProjector],
})
export class SalesModule {}
```

## 27. `backend/src/app.module.ts`

```ts
import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE, Reflector } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { validationExceptionFactory } from './common/validation/validation-exception-factory.js';
import { appConfig } from './config/app.config.js';
import { databaseConfig } from './config/database.config.js';
import { validateEnv } from './config/env.validation.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { authConfig } from './config/auth.config.js';
import { OrganizationModule } from './organization/organization.module.js';
import { EventModule } from './event/event.module.js';
import { TicketTypeModule } from './ticket-type/ticket-type.module.js';
import { CreditsModule } from './credits/credits.module.js';
import { ReservationModule } from './reservation/reservation.module.js';
import { RedisModule } from './redis/redis.module.js';
import { CacheModule } from './cache/cache.module.js';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { redisConfig } from './config/redis.config.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { STRICT_RATE_LIMIT } from './rate-limit/strict-rate-limit.decorator.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { QueueModule } from './queue/queue.module.js';
import { kafkaConfig } from './config/kafka.config.js';
import { SalesModule } from './sales/sales.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // One .env at the repository root is the single source of truth for both
      // Docker Compose and this application, so the database credentials cannot
      // drift apart. Resolved against the working directory, which is
      // `backend/` for every npm script here. From Phase 10 the container gets
      // its variables injected and reads no file at all.
      envFilePath: '../.env',

      load: [appConfig, databaseConfig, authConfig, redisConfig, kafkaConfig],
      validate: validateEnv,
    }),
    RedisModule,
    CacheModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule.forFeature(redisConfig), RateLimitModule],
      inject: [redisConfig.KEY, RedisThrottlerStorage, Reflector],
      useFactory: (
        config: ConfigType<typeof redisConfig>,
        storage: RedisThrottlerStorage,
        reflector: Reflector,
      ) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: config.rateLimitWindowSeconds * 1000,
            limit: config.rateLimitMax,
          },
          {
            name: 'auth',
            ttl: config.rateLimitWindowSeconds * 1000,
            limit: config.rateLimitAuthMax,
            skipIf: (context) =>
              reflector.get<boolean>(
                STRICT_RATE_LIMIT,
                context.getHandler(),
              ) !== true,
          },
        ],
      }),
    }),
    QueueModule,
    DatabaseModule,
    HealthModule,
    // UsersModule arrives through AuthModule
    AuthModule,
    OrganizationModule,
    EventModule,
    TicketTypeModule,
    CreditsModule,
    ReservationModule,
    SalesModule,
  ],
  providers: [
    {
      // Registered through the DI container rather than
      // `app.useGlobalPipes()`, so global behaviour is declared in one place
      // and can take injected dependencies later without being rewritten.
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
        exceptionFactory: validationExceptionFactory,
      }),
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule { }
```

## 28. `backend/vitest.config.e2e.ts`

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],

    // The end-to-end suite talks to one real database. Running files in
    // parallel would let them interfere with each other's state.
    fileParallelism: false,

    // Removes the Kafka topics each test app created.
    globalSetup: ['./test/kafka-global-setup.ts'],
  },
});
```

## 29. `backend/test/support/kafka.ts`

```ts
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { randomUUID } from 'node:crypto';
import type { KafkaService } from '../../src/kafka/kafka.service.js';

// Every e2e test app gets topics and groups under its own `test-<uuid>.` namespace.
export const TEST_NAMESPACE_PREFIX = 'test-';

export interface Received {
  partition: number;
  message: KafkaJS.KafkaMessage;
}

export function header(message: KafkaJS.KafkaMessage, name: string): string {
  const value = message.headers?.[name];

  return Array.isArray(value) ? String(value[0]) : String(value);
}

// Reads a topic from its start in a fresh group until `done` is satisfied or time runs out.
export async function readTopic(
  kafka: KafkaService,
  topic: string,
  done: (received: Received[]) => boolean,
  timeoutMs = 20000,
): Promise<Received[]> {
  const received: Received[] = [];
  const consumer = kafka.consumer(`reader-${randomUUID()}`);

  await consumer.connect();

  try {
    await consumer.subscribe({ topics: [topic] });
    await consumer.run({
      eachMessage: ({ partition, message }) => {
        received.push({ partition, message });

        return Promise.resolve();
      },
    });

    const deadline = Date.now() + timeoutMs;

    while (!done(received) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return received;
  } finally {
    await consumer.disconnect();
  }
}
```

## 30. `backend/test/create-test-app.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { kafkaConfig } from '../src/config/kafka.config.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';
import { TEST_NAMESPACE_PREFIX } from './support/kafka.js';

export interface TestAppOptions {
  // Keep the real Redis-backed limiter. Only the rate-limit suite wants it.
  rateLimit?: boolean;
  sweep?: boolean;
  // Off by default: suites call OutboxRelay.publishBatch() themselves.
  relay?: boolean;
}

// Never blocks, so a suite's own traffic cannot trip the limiter.
const unlimitedStorage: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    }),
};

/**
 * Boots the real application the way `main.ts` does, so end-to-end tests
 * exercise the actual global prefix, body limits, pipe and filter rather than a
 * differently-configured stand-in.
 *
 * Requires the development Postgres, Redis and Kafka to be running:
 * `docker compose up -d` from the repository root. Phase 9 replaces that with
 * Testcontainers.
 */
export async function createTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] });

  // Its own topics and groups: no message from another suite, the dev server or an earlier run.
  builder.overrideProvider(kafkaConfig.KEY).useFactory({
    factory: () => ({
      ...kafkaConfig(),
      namespace: `${TEST_NAMESPACE_PREFIX}${randomUUID()}.`,
    }),
  });

  if (options.sweep !== true) {
    builder.overrideProvider(ReservationExpiryScheduler).useValue({});
  }

  if (options.relay !== true) {
    builder.overrideProvider(OutboxScheduler).useValue({});
  }

  if (options.rateLimit !== true) {
    builder.overrideProvider(ThrottlerStorage).useValue(unlimitedStorage);
  }

  const moduleFixture = await builder.compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
```

## 31. `backend/test/kafka-global-setup.ts`

```ts
import confluent from '@confluentinc/kafka-javascript';
import { TEST_NAMESPACE_PREFIX } from './support/kafka.js';

// Deletes the topics every test app created under its own namespace, once all suites are done.
export async function teardown(): Promise<void> {
  process.loadEnvFile('../.env');

  const brokers = String(process.env.KAFKA_BROKERS)
    .split(',')
    .map((broker) => broker.trim());
  const admin = new confluent.KafkaJS.Kafka({
    kafkaJS: { brokers, logLevel: confluent.KafkaJS.logLevel.WARN },
  }).admin();

  await admin.connect();

  try {
    const topics = (await admin.listTopics()).filter((topic) =>
      topic.startsWith(TEST_NAMESPACE_PREFIX),
    );

    if (topics.length > 0) {
      await admin.deleteTopics({ topics });
    }
  } finally {
    await admin.disconnect();
  }
}
```

## 32. `backend/test/kafka.e2e-spec.ts`

```ts
import confluent from '@confluentinc/kafka-javascript';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource, EntityManager } from 'typeorm';
import {
  type EventEnvelope,
  PoisonMessageError,
} from '../src/kafka/event-envelope.js';
import { KafkaService } from '../src/kafka/kafka.service.js';
import { DomainEvent } from '../src/outbox/domain-events.js';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
import { ReservationExpiryConsumer } from '../src/reservation/reservation-expiry.consumer.js';
import {
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from '../src/reservation/reservation-queue.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { TicketSalesProjector } from '../src/sales/ticket-sales.projector.js';
import { createTestApp } from './create-test-app.js';
import { header, readTopic, type Received } from './support/kafka.js';

const PASSWORD = 'a-long-enough-password';
const { ErrorCodes, KafkaJSError } = confluent.KafkaJS;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function byKey(key: string): (received: Received) => boolean {
  return (received) => received.message.key?.toString() === key;
}

interface Account {
  id: string;
  token: string;
}

interface OutboxRow {
  id: string;
  event_type: string;
  version: number;
  created_at: Date;
  aggregate_id: string;
  payload: Record<string, unknown>;
}

// Truncates outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations.
describe('Kafka (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let relay: OutboxRelay;
  let kafka: KafkaService;
  let expiry: ReservationExpiryConsumer;
  let projector: TicketSalesProjector;
  let expiryQueue: Queue;

  let admin: Account;
  let buyer: Account;

  let organization: string;
  let tier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<Account> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    return { id: me.body.id, token: login.body.accessToken };
  }

  async function publishedTier(quantityTotal: number): Promise<string> {
    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha Live', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);

    return created.body.id;
  }

  async function reserve(quantity: number): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId: tier, quantity })
      .expect(201);

    return response.body.id;
  }

  async function confirm(id: string): Promise<void> {
    await request(app.getHttpServer())
      .post(`/api/v1/reservations/${id}/confirm`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(201);
  }

  async function backdate(id: string): Promise<void> {
    await dataSource.query(
      "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
  }

  // The envelope the relay would send for this outbox row, for calling a consumer directly.
  async function envelopeFor(
    aggregateId: string,
    eventType: string,
  ): Promise<EventEnvelope> {
    const rows: OutboxRow[] = await dataSource.query(
      `SELECT id, event_type, version, created_at, aggregate_id, payload
         FROM outbox WHERE aggregate_id = $1 AND event_type = $2`,
      [aggregateId, eventType],
    );
    const row = rows[0];

    if (row === undefined) {
      throw new Error(`No ${eventType} for ${aggregateId}`);
    }

    return {
      eventId: row.id,
      eventType: row.event_type,
      version: row.version,
      occurredAt: row.created_at.toISOString(),
      aggregateId: row.aggregate_id,
      payload: row.payload,
    };
  }

  async function salesOf(tierId: string): Promise<unknown[]> {
    return dataSource.query(
      'SELECT tickets_sold, credits_earned FROM ticket_type_sales WHERE ticket_type_id = $1',
      [tierId],
    );
  }

  async function jobScheduled(id: string, timeoutMs = 20000): Promise<boolean> {
    return waitUntil(
      async () => (await expiryQueue.getJobState(`expire-${id}`)) === 'delayed',
      timeoutMs,
    );
  }

  async function waitUntil(
    check: () => Promise<boolean>,
    timeoutMs = 5000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await check()) {
        return true;
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return false;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    relay = app.get(OutboxRelay);
    kafka = app.get(KafkaService);
    expiry = app.get(ReservationExpiryConsumer);
    projector = app.get(TicketSalesProjector);
    expiryQueue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));

    // A dev boot's relay or sweep would race this suite's own calls.
    await app
      .get<Queue>(getQueueToken(OUTBOX_QUEUE))
      .removeJobScheduler(PUBLISH_OUTBOX);
    await expiryQueue.removeJobScheduler(SWEEP_EXPIRED);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await expiryQueue.drain(true);
    await app.close();
  });

  beforeEach(async () => {
    await expiryQueue.drain(true);

    await dataSource.query(
      'TRUNCATE TABLE outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com', 'ADMIN');
    buyer = await registerAndLogin('buyer@example.com');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;
    tier = await publishedTier(100);
  });

  describe('the relay', () => {
    it('publishes the envelope, keyed by the reservation', async () => {
      const id = await reserve(2);

      expect(await relay.publishBatch()).toBe(1);

      const expected = await envelopeFor(id, DomainEvent.ReservationCreated);
      const mine = (
        await readTopic(kafka, kafka.eventsTopic, (received) =>
          received.some(byKey(id)),
        )
      ).filter(byKey(id));

      expect(mine).toHaveLength(1);
      expect(JSON.parse(String(mine[0].message.value))).toEqual(expected);
      expect(header(mine[0].message, 'event-type')).toBe(
        DomainEvent.ReservationCreated,
      );
      expect(header(mine[0].message, 'event-version')).toBe('1');
    }, 30000);

    it("keeps one reservation's events on one partition, in order", async () => {
      const id = await reserve(1);

      await backdate(id);
      await reservations.expireIfDue(id);

      expect(await relay.publishBatch()).toBe(2);

      const mine = (
        await readTopic(
          kafka,
          kafka.eventsTopic,
          (received) => received.filter(byKey(id)).length >= 2,
        )
      ).filter(byKey(id));

      expect(new Set(mine.map((received) => received.partition)).size).toBe(1);
      expect(
        mine.map((received) => header(received.message, 'event-type')),
      ).toEqual([
        DomainEvent.ReservationCreated,
        DomainEvent.ReservationExpired,
      ]);
    }, 30000);

    // A broker outage must not spend attempts: the events are fine, Kafka is not.
    it('stops the batch on a broker failure without counting attempts', async () => {
      await reserve(1);
      await reserve(1);

      vi.spyOn(kafka, 'publish').mockRejectedValue(
        new KafkaJSError('Message timed out', {
          code: ErrorCodes.ERR__MSG_TIMED_OUT,
        }),
      );

      expect(await relay.publishBatch()).toBe(0);

      const rows: unknown[] = await dataSource.query(
        `SELECT attempts, last_error,
                published_at IS NOT NULL AS published,
                locked_until IS NOT NULL AS locked
           FROM outbox`,
      );

      expect(rows).toEqual(
        Array(2).fill({
          attempts: 0,
          last_error: null,
          published: false,
          locked: false,
        }),
      );

      vi.restoreAllMocks();

      expect(await relay.publishBatch()).toBe(2);
    });

    it('counts an attempt when Kafka refuses the message itself', async () => {
      const refused = await reserve(1);
      const other = await reserve(1);
      const publish = kafka.publish.bind(kafka);

      vi.spyOn(kafka, 'publish').mockImplementation((topic, message) =>
        message.key === refused
          ? Promise.reject(
              new KafkaJSError('Message too large', {
                code: ErrorCodes.ERR_MSG_SIZE_TOO_LARGE,
              }),
            )
          : publish(topic, message),
      );

      expect(await relay.publishBatch()).toBe(1);

      const rows: unknown[] = await dataSource.query(
        `SELECT aggregate_id, attempts, last_error,
                published_at IS NOT NULL AS published
           FROM outbox ORDER BY position`,
      );

      expect(rows).toEqual([
        {
          aggregate_id: refused,
          attempts: 1,
          last_error: 'Message too large',
          published: false,
        },
        { aggregate_id: other, attempts: 0, last_error: null, published: true },
      ]);
    });
  });

  describe('the expiry consumer', () => {
    it('schedules the expiry job from the Kafka message', async () => {
      const id = await reserve(2);

      await relay.publishBatch();

      expect(await jobScheduled(id)).toBe(true);
    }, 30000);

    it('schedules one job however often the message arrives', async () => {
      const id = await reserve(2);
      const envelope = await envelopeFor(id, DomainEvent.ReservationCreated);

      await expiry.handle(envelope);
      await expiry.handle(envelope);

      const delayed = await expiryQueue.getDelayed();

      expect(
        delayed.filter((job) => job.data.reservationId === id),
      ).toHaveLength(1);
    });

    it('treats an unsupported version as poison', async () => {
      const id = await reserve(1);
      const envelope = await envelopeFor(id, DomainEvent.ReservationCreated);

      await expect(expiry.handle({ ...envelope, version: 99 })).rejects.toThrow(
        PoisonMessageError,
      );
    });

    it('retries a transient failure, then succeeds', async () => {
      const id = await reserve(1);

      vi.spyOn(expiryQueue, 'add').mockRejectedValueOnce(
        new Error('Connection is closed.'),
      );

      await relay.publishBatch();

      expect(await jobScheduled(id)).toBe(true);
    }, 30000);

    // Dead-lettered and committed, so the partition behind it moves on.
    it('dead-letters what its retries cannot fix, then moves on', async () => {
      const failing = await reserve(1);

      vi.spyOn(expiryQueue, 'add').mockRejectedValue(
        new Error('Connection is closed.'),
      );

      await relay.publishBatch();

      const dead = (
        await readTopic(kafka, kafka.deadLetterTopic, (received) =>
          received.some(byKey(failing)),
        )
      ).filter(byKey(failing));

      expect(dead).toHaveLength(1);
      expect(header(dead[0].message, 'x-consumer-group')).toBe(
        'reservation-expiry',
      );
      expect(header(dead[0].message, 'x-error')).toBe('Connection is closed.');
      expect(header(dead[0].message, 'x-original-topic')).toBe(
        kafka.eventsTopic,
      );

      vi.restoreAllMocks();

      const next = await reserve(1);

      // Same key, so the same partition as the dead-lettered message.
      await kafka.publish(kafka.eventsTopic, {
        key: failing,
        value: JSON.stringify(
          await envelopeFor(next, DomainEvent.ReservationCreated),
        ),
      });

      expect(await jobScheduled(next)).toBe(true);
    }, 45000);

    it('does not hang on a queue.add that never settles', async () => {
      const id = await reserve(1);

      vi.spyOn(expiryQueue, 'add').mockReturnValue(
        new Promise<never>(() => undefined),
      );

      await relay.publishBatch();

      const dead = (
        await readTopic(kafka, kafka.deadLetterTopic, (received) =>
          received.some(byKey(id)),
        )
      ).filter(byKey(id));

      expect(header(dead[0].message, 'x-error')).toContain('timed out');
    }, 45000);
  });

  describe('poison messages', () => {
    it('dead-letters a message that is not JSON, once per group', async () => {
      const key = `poison-${randomUUID()}`;

      await kafka.publish(kafka.eventsTopic, { key, value: 'not json' });

      const dead = (
        await readTopic(
          kafka,
          kafka.deadLetterTopic,
          (received) => received.filter(byKey(key)).length >= 2,
        )
      ).filter(byKey(key));

      expect(
        dead
          .map((received) => header(received.message, 'x-consumer-group'))
          .sort(),
      ).toEqual(['reservation-expiry', 'ticket-sales']);
      expect(
        dead.every(
          (received) =>
            header(received.message, 'x-error') === 'Message is not JSON',
        ),
      ).toBe(true);
      expect(String(dead[0].message.value)).toBe('not json');
    }, 30000);
  });

  describe('the sales projection', () => {
    it('counts a confirmed payment, end to end', async () => {
      const id = await reserve(2);

      await confirm(id);

      expect(await relay.publishBatch()).toBe(2);
      expect(
        await waitUntil(async () => (await salesOf(tier)).length === 1, 20000),
      ).toBe(true);
      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 2, credits_earned: 50 },
      ]);
    }, 30000);

    it('counts a redelivered payment once', async () => {
      const id = await reserve(2);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      await projector.handle(envelope);
      await projector.handle(envelope);

      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 2, credits_earned: 50 },
      ]);
      expect(
        await dataSource.query('SELECT consumer, event_id FROM inbox'),
      ).toEqual([{ consumer: 'ticket-sales', event_id: envelope.eventId }]);
    });

    // A failed effect must take its inbox row with it, or the retry would be skipped as a duplicate.
    it('rolls the inbox row back with a failed effect', async () => {
      const id = await reserve(2);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      vi.spyOn(EntityManager.prototype, 'query').mockRejectedValueOnce(
        new Error('connection lost'),
      );

      await expect(projector.handle(envelope)).rejects.toThrow(
        'connection lost',
      );
      expect(await dataSource.query('SELECT event_id FROM inbox')).toEqual([]);

      await projector.handle(envelope);

      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 2, credits_earned: 50 },
      ]);
    });

    it('upcasts a v1 payment from its reservation', async () => {
      const id = await reserve(3);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      // The v1 shape: no ticketTypeId, no quantity.
      await projector.handle({
        ...envelope,
        version: 1,
        payload: {
          paymentId: envelope.payload.paymentId,
          reservationId: id,
          userId: buyer.id,
          amountCredits: 75,
        },
      });

      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 3, credits_earned: 75 },
      ]);
    });

    it('treats an unsupported version as poison', async () => {
      const id = await reserve(1);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      await expect(
        projector.handle({ ...envelope, version: 3 }),
      ).rejects.toThrow(PoisonMessageError);
    });
  });
});
```

## 33. `backend/test/outbox.e2e-spec.ts`

```ts
import confluent from '@confluentinc/kafka-javascript';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import type { EventEnvelope } from '../src/kafka/event-envelope.js';
import { KafkaService } from '../src/kafka/kafka.service.js';
import { DomainEvent } from '../src/outbox/domain-events.js';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { MAX_ATTEMPTS, OutboxRelay } from '../src/outbox/outbox.relay.js';
import { OutboxService } from '../src/outbox/outbox.service.js';
import {
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from '../src/reservation/reservation-queue.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { createTestApp } from './create-test-app.js';
import {
  closeTransactions,
  errorCode,
  openTransactions,
} from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const { ErrorCodes, KafkaJSError } = confluent.KafkaJS;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Account {
  id: string;
  token: string;
}

interface OutboxState {
  event_type: string;
  aggregate_id: string;
  attempts: number;
  last_error: string | null;
  published: boolean;
  locked: boolean;
}

// Truncates outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations.
describe('Outbox (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let relay: OutboxRelay;
  let kafka: KafkaService;
  let expiryQueue: Queue;

  let admin: Account;
  let buyer: Account;

  let organization: string;
  let tier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<Account> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    return { id: me.body.id, token: login.body.accessToken };
  }

  async function publishedTier(quantityTotal: number): Promise<string> {
    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha Live', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);

    return created.body.id;
  }

  async function reserve(
    quantity: number,
    ticketTypeId = tier,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId, quantity })
      .expect(201);

    return response.body.id;
  }

  async function backdate(id: string): Promise<void> {
    await dataSource.query(
      "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
  }

  async function countOf(table: 'outbox' | 'reservations'): Promise<number> {
    const rows: { count: string }[] = await dataSource.query(
      `SELECT count(*) FROM ${table}`,
    );

    return Number(rows[0]?.count);
  }

  async function availableOf(tierId: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [tierId],
    );

    return rows[0]?.quantity_available;
  }

  async function outboxState(): Promise<OutboxState[]> {
    return dataSource.query(
      `SELECT event_type, aggregate_id, attempts, last_error,
              published_at IS NOT NULL AS published,
              locked_until IS NOT NULL AS locked
         FROM outbox
        ORDER BY position`,
    );
  }

  // Records what the relay sends to Kafka, in order, and still sends it.
  function recordPublished(): string[] {
    const published: string[] = [];
    const publish = kafka.publish.bind(kafka);

    vi.spyOn(kafka, 'publish').mockImplementation((topic, message) => {
      const envelope: EventEnvelope = JSON.parse(String(message.value));

      published.push(`${envelope.eventType} ${envelope.aggregateId}`);

      return publish(topic, message);
    });

    return published;
  }

  async function explain(sql: string): Promise<string> {
    const plan: { 'QUERY PLAN': string }[] = await dataSource.query(
      `EXPLAIN ${sql}`,
    );

    return plan.map((row) => row['QUERY PLAN']).join('\n');
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    relay = app.get(OutboxRelay);
    kafka = app.get(KafkaService);
    expiryQueue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));

    // A dev boot's relay or sweep would race this suite's own calls.
    await app
      .get<Queue>(getQueueToken(OUTBOX_QUEUE))
      .removeJobScheduler(PUBLISH_OUTBOX);
    await expiryQueue.removeJobScheduler(SWEEP_EXPIRED);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await expiryQueue.drain(true);
    await app.close();
  });

  beforeEach(async () => {
    await expiryQueue.drain(true);

    await dataSource.query(
      'TRUNCATE TABLE outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com', 'ADMIN');
    buyer = await registerAndLogin('buyer@example.com');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;
    tier = await publishedTier(100);
  });

  describe('the table', () => {
    it('has no foreign key, by design', async () => {
      const rows: { count: string }[] = await dataSource.query(
        "SELECT count(*) FROM pg_constraint WHERE conrelid = 'outbox'::regclass AND contype = 'f'",
      );

      expect(Number(rows[0]?.count)).toBe(0);
    });

    it('refuses a negative attempt count', async () => {
      const failure = await dataSource
        .query(
          `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, attempts)
           VALUES ('reservation', gen_random_uuid(), 'test.noop', '{}', -1)`,
        )
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      expect(errorCode(failure)).toBe('23514');
    });

    // Seeded, or the planner picks a sequential scan and the assertion proves nothing.
    it('serves the relay from the partial index, and only with its predicate', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, published_at)
         SELECT 'reservation', gen_random_uuid(), 'test.noop', '{}', now()
           FROM generate_series(1, 3000)`,
      );
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         SELECT 'reservation', gen_random_uuid(), 'test.noop', '{}'
           FROM generate_series(1, 5)`,
      );
      await dataSource.query('ANALYZE outbox');

      const claim = (predicate: string): string => `SELECT id FROM outbox
        WHERE ${predicate}
          AND attempts < 10
          AND (locked_until IS NULL OR locked_until < now())
        ORDER BY position
        LIMIT 50
        FOR UPDATE SKIP LOCKED`;

      expect(await explain(claim('published_at IS NULL'))).toContain(
        'outbox_unpublished_index',
      );
      expect(await explain(claim('true'))).not.toContain(
        'outbox_unpublished_index',
      );
    });
  });

  describe('written in the same transaction', () => {
    it('a reservation writes one ReservationCreated row, unpublished, ids only', async () => {
      const id = await reserve(2);

      const rows: unknown[] = await dataSource.query(
        'SELECT aggregate_type, aggregate_id, event_type, version, payload, published_at, attempts FROM outbox',
      );
      const expiry: { expires_at: Date }[] = await dataSource.query(
        'SELECT expires_at FROM reservations WHERE id = $1',
        [id],
      );

      expect(rows).toEqual([
        {
          aggregate_type: 'reservation',
          aggregate_id: id,
          event_type: DomainEvent.ReservationCreated,
          version: 1,
          payload: {
            reservationId: id,
            ticketTypeId: tier,
            userId: buyer.id,
            quantity: 2,
            expiresAt: expiry[0]?.expires_at.toISOString(),
          },
          published_at: null,
          attempts: 0,
        },
      ]);
    });

    it('a refused reservation writes nothing', async () => {
      const small = await publishedTier(1);

      await reserve(1, small);
      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ ticketTypeId: small, quantity: 1 })
        .expect(409);

      expect(await countOf('outbox')).toBe(1);
    });

    it('a transaction that fails after the outbox write takes the row with it', async () => {
      const outbox = app.get(OutboxService);
      const record = outbox.record.bind(outbox);

      vi.spyOn(outbox, 'record').mockImplementation(async (manager, event) => {
        await record(manager, event);
        throw new Error('fails after the outbox write');
      });

      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ ticketTypeId: tier, quantity: 2 })
        .expect(500);

      expect(await countOf('outbox')).toBe(0);
      expect(await countOf('reservations')).toBe(0);
      expect(await availableOf(tier)).toBe(100);
    });

    it('confirming writes PaymentCompleted once', async () => {
      const id = await reserve(2);

      for (const expected of [201, 409]) {
        await request(app.getHttpServer())
          .post(`/api/v1/reservations/${id}/confirm`)
          .set('Authorization', `Bearer ${buyer.token}`)
          .expect(expected);
      }

      const payments: { id: string }[] = await dataSource.query(
        'SELECT id FROM payments WHERE reservation_id = $1',
        [id],
      );
      const rows: unknown[] = await dataSource.query(
        'SELECT version, payload FROM outbox WHERE event_type = $1',
        [DomainEvent.PaymentCompleted],
      );

      expect(rows).toEqual([
        {
          version: 2,
          payload: {
            paymentId: payments[0]?.id,
            reservationId: id,
            userId: buyer.id,
            ticketTypeId: tier,
            quantity: 2,
            amountCredits: 50,
          },
        },
      ]);
    });

    it('expiring writes ReservationExpired once, however often it runs', async () => {
      const id = await reserve(3);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(true);
      expect(await reservations.expireIfDue(id)).toBe(false);

      const rows: unknown[] = await dataSource.query(
        'SELECT payload FROM outbox WHERE event_type = $1',
        [DomainEvent.ReservationExpired],
      );

      expect(rows).toEqual([
        { payload: { reservationId: id, ticketTypeId: tier, quantity: 3 } },
      ]);
    });
  });

  describe('the relay', () => {
    it('publishes in order and marks each row', async () => {
      const first = await reserve(1);
      const second = await reserve(1);

      await backdate(first);
      await reservations.expireIfDue(first);

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(3);
      expect(published).toEqual([
        `${DomainEvent.ReservationCreated} ${first}`,
        `${DomainEvent.ReservationCreated} ${second}`,
        `${DomainEvent.ReservationExpired} ${first}`,
      ]);

      const rows: unknown[] = await dataSource.query(
        'SELECT published_at IS NOT NULL AS published, locked_until FROM outbox',
      );

      expect(rows).toEqual(
        Array(3).fill({ published: true, locked_until: null }),
      );
    });

    // The flake that found this: Docker's VM clock stepped back between two inserts.
    it('orders by insertion, not by the clock', async () => {
      const id = await reserve(1);

      await backdate(id);
      await reservations.expireIfDue(id);
      // What a database clock stepping back leaves behind.
      await dataSource.query(
        "UPDATE outbox SET created_at = created_at - interval '1 minute' WHERE event_type = $1",
        [DomainEvent.ReservationExpired],
      );

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(2);
      expect(published).toEqual([
        `${DomainEvent.ReservationCreated} ${id}`,
        `${DomainEvent.ReservationExpired} ${id}`,
      ]);
    });

    it('does not publish a marked row again', async () => {
      await reserve(1);

      expect(await relay.publishBatch()).toBe(1);
      expect(await relay.publishBatch()).toBe(0);
    });

    it('a failure holds back its own aggregate, not the others', async () => {
      const failing = await reserve(1);
      const healthy = await reserve(1);

      await backdate(failing);
      await reservations.expireIfDue(failing);

      const publish = kafka.publish.bind(kafka);

      // Kafka refuses the message itself, so it counts; a broker outage would not.
      vi.spyOn(kafka, 'publish').mockImplementation((topic, message) =>
        message.key === failing &&
        message.headers?.['event-type'] === DomainEvent.ReservationCreated
          ? Promise.reject(
              new KafkaJSError('Message too large', {
                code: ErrorCodes.ERR_MSG_SIZE_TOO_LARGE,
              }),
            )
          : publish(topic, message),
      );

      expect(await relay.publishBatch()).toBe(1);
      expect(await outboxState()).toEqual([
        {
          event_type: DomainEvent.ReservationCreated,
          aggregate_id: failing,
          attempts: 1,
          last_error: 'Message too large',
          published: false,
          locked: false,
        },
        {
          event_type: DomainEvent.ReservationCreated,
          aggregate_id: healthy,
          attempts: 0,
          last_error: null,
          published: true,
          locked: false,
        },
        // Held back, not failed: no attempt counted, lease released.
        {
          event_type: DomainEvent.ReservationExpired,
          aggregate_id: failing,
          attempts: 0,
          last_error: null,
          published: false,
          locked: false,
        },
      ]);

      vi.restoreAllMocks();

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(2);
      expect(published).toEqual([
        `${DomainEvent.ReservationCreated} ${failing}`,
        `${DomainEvent.ReservationExpired} ${failing}`,
      ]);
    });

    it('two relays never publish the same row', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         SELECT 'reservation', gen_random_uuid(), 'test.noop', jsonb_build_object('n', n)
           FROM generate_series(1, 40) AS n`,
      );

      const seen: number[] = [];
      let second: Promise<number> | undefined;

      // The second relay starts mid-batch, after the first one's claim committed:
      // only the lease keeps it off those rows.
      vi.spyOn(kafka, 'publish').mockImplementation(async (_topic, message) => {
        const envelope: EventEnvelope = JSON.parse(String(message.value));

        seen.push(Number(envelope.payload.n));
        second ??= relay.publishBatch(20);
        await sleep(10);
      });

      const first = await relay.publishBatch(20);

      expect([first, await second]).toEqual([20, 20]);
      expect(seen).toHaveLength(40);
      expect(new Set(seen).size).toBe(40);
    });

    it('skips rows another relay holds instead of waiting for them', async () => {
      await reserve(1);

      const [holder] = await openTransactions(dataSource, 1);

      try {
        await holder.query('SELECT id FROM outbox FOR UPDATE');

        const outcome = await Promise.race([
          relay.publishBatch(),
          sleep(2000).then(() => 'blocked' as const),
        ]);

        expect(outcome).toBe(0);
      } finally {
        await closeTransactions([holder]);
      }

      expect(await relay.publishBatch()).toBe(1);
    });

    // The guarantee: a relay that dies after claiming loses nothing.
    it('a row claimed by a relay that died comes back when its lease runs out', async () => {
      const id = await reserve(2);

      await dataSource.query(
        "UPDATE outbox SET locked_until = now() + interval '30 seconds'",
      );

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(0);
      expect(published).toEqual([]);

      await dataSource.query(
        "UPDATE outbox SET locked_until = now() - interval '1 second'",
      );

      expect(await relay.publishBatch()).toBe(1);
      expect(published).toEqual([`${DomainEvent.ReservationCreated} ${id}`]);
    });

    it('skips rows past the attempt limit', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, attempts)
         VALUES ('reservation', gen_random_uuid(), 'test.noop', '{}', $1),
                ('reservation', gen_random_uuid(), 'test.noop', '{}', $2)`,
        [MAX_ATTEMPTS, MAX_ATTEMPTS - 1],
      );

      expect(await relay.publishBatch()).toBe(1);

      const rows: unknown[] = await dataSource.query(
        'SELECT attempts, published_at IS NOT NULL AS published FROM outbox ORDER BY attempts',
      );

      expect(rows).toEqual([
        { attempts: MAX_ATTEMPTS - 1, published: true },
        { attempts: MAX_ATTEMPTS, published: false },
      ]);
    });
  });

  describe('purge', () => {
    it('removes published rows older than seven days, and nothing else', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, published_at, created_at)
         VALUES ('reservation', gen_random_uuid(), 'old', '{}', now() - interval '8 days', now() - interval '8 days'),
                ('reservation', gen_random_uuid(), 'recent', '{}', now() - interval '1 day', now() - interval '1 day'),
                ('reservation', gen_random_uuid(), 'stuck', '{}', NULL, now() - interval '30 days')`,
      );

      expect(await app.get(OutboxService).purgePublished()).toBe(1);

      const rows: unknown[] = await dataSource.query(
        'SELECT event_type FROM outbox ORDER BY event_type',
      );

      expect(rows).toEqual([{ event_type: 'recent' }, { event_type: 'stuck' }]);
    });
  });
});
```

## 34. `backend/test/reservation-expiry.e2e-spec.ts`

```ts
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
  SWEEP_PRIORITY,
} from '../src/reservation/reservation-queue.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { createTestApp } from './create-test-app.js';
import { errorCode } from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface Account {
  id: string;
  token: string;
}

// Truncates outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations.
describe('Reservation expiry (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let queue: Queue;
  let relay: OutboxRelay;

  let admin: Account;
  let buyer: Account;

  let organization: string;
  let tier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<Account> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    return { id: me.body.id, token: login.body.accessToken };
  }

  async function publishedTier(quantityTotal: number): Promise<string> {
    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha Live', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);

    return created.body.id;
  }

  async function reserve(
    quantity: number,
    ticketTypeId = tier,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId, quantity })
      .expect(201);

    return response.body.id;
  }

  // Publishes ReservationCreated, waits for the Kafka consumer to queue the job, then runs it now.
  async function promoteExpiry(id: string): Promise<void> {
    await relay.publishBatch();

    const queued = await jobQueued(id);
    const job = await queue.getJob(`expire-${id}`);

    if (!queued || job === undefined) {
      throw new Error(`No expiry job for ${id}`);
    }

    await job.promote();
  }

  async function jobQueued(id: string): Promise<boolean> {
    return waitUntil(
      async () => (await queue.getJob(`expire-${id}`)) !== undefined,
      20000,
    );
  }

  async function jobStateOf(id: string): Promise<string> {
    return queue.getJobState(`expire-${id}`);
  }

  // Ceiling down to what is left, so returning any ticket trips the CHECK.
  async function poison(tierId: string): Promise<void> {
    await dataSource.query(
      'UPDATE ticket_types SET quantity_total = quantity_available WHERE id = $1',
      [tierId],
    );
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Makes a reservation due without waiting out RESERVATION_TTL_MINUTES.
  async function backdate(id: string): Promise<void> {
    await dataSource.query(
      "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
  }

  async function availableOf(tierId: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [tierId],
    );

    return rows[0]?.quantity_available;
  }

  async function statusOf(id: string): Promise<string | undefined> {
    const rows: { status: string }[] = await dataSource.query(
      'SELECT status FROM reservations WHERE id = $1',
      [id],
    );

    return rows[0]?.status;
  }

  async function waitUntil(
    check: () => Promise<boolean>,
    timeoutMs = 5000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await check()) {
        return true;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    return false;
  }

  // Its own function so the shutdown test can boot a fresh app.
  async function boot(): Promise<void> {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    queue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));
    relay = app.get(OutboxRelay);
  }

  beforeAll(async () => {
    await boot();
    // sweep: false and relay: false stop this app registering them; they cannot stop a dev boot's.
    await queue.removeJobScheduler(SWEEP_EXPIRED);
    await app
      .get<Queue>(getQueueToken(OUTBOX_QUEUE))
      .removeJobScheduler(PUBLISH_OUTBOX);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await queue.drain(true);
    await app.close();
  });

  beforeEach(async () => {
    // Delayed jobs outlive a truncate, so they go too: a job left pointing at a
    // deleted row would be noise in the next test's logs.
    await queue.drain(true);

    await dataSource.query(
      'TRUNCATE TABLE outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com', 'ADMIN');
    buyer = await registerAndLogin('buyer@example.com');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;
    tier = await publishedTier(100);
  });

  describe('expireIfDue', () => {
    it('releases a due reservation and returns its inventory', async () => {
      const id = await reserve(3);

      expect(await availableOf(tier)).toBe(97);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(true);
      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    });

    // The whole point of the phase: a second run must be a no-op.
    it('run twice returns the inventory exactly once', async () => {
      const id = await reserve(4);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(true);
      expect(await reservations.expireIfDue(id)).toBe(false);

      expect(await availableOf(tier)).toBe(100);
    });

    it('leaves a confirmed reservation alone', async () => {
      const id = await reserve(2);

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/confirm`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      // Due by the clock, but no longer PENDING.
      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(false);
      expect(await statusOf(id)).toBe('CONFIRMED');
      expect(await availableOf(tier)).toBe(98);
    });

    it('leaves a cancelled reservation alone', async () => {
      const id = await reserve(2);

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(false);
      expect(await statusOf(id)).toBe('CANCELLED');
      // Cancelling already returned them; expiry must not return them again.
      expect(await availableOf(tier)).toBe(100);
    });

    it('leaves a reservation that is not due yet', async () => {
      const id = await reserve(2);

      expect(await reservations.expireIfDue(id)).toBe(false);
      expect(await statusOf(id)).toBe('PENDING');
      expect(await availableOf(tier)).toBe(98);
    });

    // Absence is not a failure: a job for a deleted reservation must not retry.
    it('returns false for an id that does not exist', async () => {
      expect(await reservations.expireIfDue(UNKNOWN_ID)).toBe(false);
    });

    it('under twenty concurrent runs, exactly one wins', async () => {
      const id = await reserve(5);

      await backdate(id);

      const outcomes = await Promise.all(
        Array.from({ length: 20 }, () => reservations.expireIfDue(id)),
      );

      expect(outcomes.filter((won) => won)).toHaveLength(1);
      expect(await availableOf(tier)).toBe(100);
    });
  });

  describe('inventory returned', () => {
    it('returns the reserved quantity, not one', async () => {
      const id = await reserve(7);

      await backdate(id);
      await reservations.expireIfDue(id);

      expect(await availableOf(tier)).toBe(100);
    });

    it('returns both quantities when two reservations expire', async () => {
      const first = await reserve(3);
      const second = await reserve(5);

      expect(await availableOf(tier)).toBe(92);

      await backdate(first);
      await backdate(second);

      expect(await reservations.expireIfDue(first)).toBe(true);
      expect(await reservations.expireIfDue(second)).toBe(true);

      expect(await availableOf(tier)).toBe(100);
    });

    // The net under the increment. If this ever fires from traffic it is a bug,
    // not contention, which is why the test provokes it directly.
    it('cannot be pushed above quantity_total', async () => {
      const failure = await dataSource
        .query(
          'UPDATE ticket_types SET quantity_available = quantity_total + 1 WHERE id = $1',
          [tier],
        )
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      expect(errorCode(failure)).toBe('23514');
      expect(await availableOf(tier)).toBe(100);
    });

    it('can be sold again once released', async () => {
      const small = await publishedTier(10);
      const id = await reserve(10, small);

      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ ticketTypeId: small, quantity: 1 })
        .expect(409);

      await backdate(id);
      expect(await reservations.expireIfDue(id)).toBe(true);

      await reserve(10, small);
      expect(await availableOf(small)).toBe(0);
    });
  });

  describe('sweepExpired', () => {
    // The reason this slice exists: recovery must not depend on Redis.
    it('releases a due reservation whose job was lost', async () => {
      const id = await reserve(6);

      await backdate(id);

      // Exactly the gap between the commit and queue.add: no job exists.
      await queue.drain(true);
      expect(await queue.getJob(`expire-${id}`)).toBeUndefined();

      expect(await reservations.sweepExpired()).toBe(1);
      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    });

    it('honours the batch limit', async () => {
      const ids = [await reserve(1), await reserve(1), await reserve(1)];

      for (const id of ids) {
        await backdate(id);
      }

      expect(await reservations.sweepExpired(2)).toBe(2);
      expect(await reservations.sweepExpired(2)).toBe(1);
      expect(await availableOf(tier)).toBe(100);
    });

    it('run twice does not return the inventory twice', async () => {
      const id = await reserve(8);

      await backdate(id);

      expect(await reservations.sweepExpired()).toBe(1);
      expect(await reservations.sweepExpired()).toBe(0);
      expect(await availableOf(tier)).toBe(100);
    });

    it('ignores reservations that are not due', async () => {
      const id = await reserve(2);

      expect(await reservations.sweepExpired()).toBe(0);
      expect(await statusOf(id)).toBe('PENDING');
      expect(await availableOf(tier)).toBe(98);
    });

    it('releases the rest of the batch when one row fails', async () => {
      const poisoned = await publishedTier(100);
      const bad = await reserve(5, poisoned);
      const good = await reserve(3);

      await backdate(good);
      // Older than `good`, so the sweep meets it first.
      await dataSource.query(
        "UPDATE reservations SET expires_at = now() - interval '2 minutes' WHERE id = $1",
        [bad],
      );
      await poison(poisoned);

      expect(await reservations.sweepExpired()).toBe(1);
      expect(await statusOf(good)).toBe('EXPIRED');
      expect(await statusOf(bad)).toBe('PENDING');
    });

    // The index was written in Phase 3 and used by nobody until now. Seeded
    // first: against an empty table the planner picks a sequential scan and the
    // assertion would prove nothing.
    it('uses reservations_status_expires_at_index', async () => {
      await dataSource.query(
        `INSERT INTO reservations (user_id, ticket_type_id, quantity, status, expires_at)
         SELECT $1, $2, 1, 'CONFIRMED', now() + interval '1 day'
           FROM generate_series(1, 3000)`,
        [buyer.id, tier],
      );
      await dataSource.query('ANALYZE reservations');

      const plan: { 'QUERY PLAN': string }[] = await dataSource.query(
        `EXPLAIN SELECT id FROM reservations
          WHERE status = 'PENDING' AND expires_at <= now()
          ORDER BY expires_at ASC
          LIMIT 100`,
      );

      const text = plan.map((row) => row['QUERY PLAN']).join('\n');

      expect(text).toContain('reservations_status_expires_at_index');
    });
  });

  describe('the queued job', () => {
    // The request writes the event, never Redis; the job comes from the Kafka consumer.
    it('is scheduled through Kafka, not by POST /reservations', async () => {
      const id = await reserve(2);

      expect(await queue.getJob(`expire-${id}`)).toBeUndefined();

      expect(await relay.publishBatch()).toBe(1);
      expect(await jobQueued(id)).toBe(true);
      expect(await queue.getJobState(`expire-${id}`)).toBe('delayed');
    }, 30000);

    // End to end: the relay publishes, the consumer queues, the worker expires.
    it('expires the reservation once the worker runs it', async () => {
      const id = await reserve(3);

      await backdate(id);
      await promoteExpiry(id);

      const expired = await waitUntil(
        async () => (await statusOf(id)) === 'EXPIRED',
      );

      expect(expired).toBe(true);
      expect(await availableOf(tier)).toBe(100);
    }, 30000);

    // A redelivered event must not be able to queue a second expiry for one row.
    it('refuses a second job under the same deterministic id', async () => {
      const id = await reserve(1);

      await relay.publishBatch();
      expect(await jobQueued(id)).toBe(true);
      await queue.add(
        'expire-reservation',
        { reservationId: id },
        {
          jobId: `expire-${id}`,
        },
      );

      const delayed = await queue.getDelayed();
      const mine = delayed.filter((job) => job.id === `expire-${id}`);

      expect(mine).toHaveLength(1);
    }, 30000);
  });

  // The processor holds this same ReservationService, so spies on it reach the worker.
  describe('failed jobs', () => {
    it('retries a transient failure and then succeeds', async () => {
      const id = await reserve(4);

      await backdate(id);

      const expire = vi
        .spyOn(reservations, 'expireIfDue')
        .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

      await promoteExpiry(id);

      expect(
        await waitUntil(async () => (await jobStateOf(id)) === 'completed'),
      ).toBe(true);
      expect(expire).toHaveBeenCalledTimes(2);
      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    }, 30000);

    // Real defaults, so about 15 s: 1 + 2 + 4 + 8 seconds between five attempts.
    it('backs off, gives up after five attempts, and leaves the rest to the sweep', async () => {
      const id = await reserve(4);

      await backdate(id);

      const calledAt: number[] = [];

      vi.spyOn(reservations, 'expireIfDue').mockImplementation(() => {
        calledAt.push(Date.now());

        return Promise.reject(new Error('Connection terminated unexpectedly'));
      });

      await promoteExpiry(id);

      expect(
        await waitUntil(async () => (await jobStateOf(id)) === 'failed', 25000),
      ).toBe(true);
      expect(calledAt).toHaveLength(5);

      const gaps = calledAt.slice(1).map((at, index) => at - calledAt[index]);
      const configured = [1000, 2000, 4000, 8000];

      // Lower bounds only: a late retry lengthens a gap, a fixed backoff fails the second one.
      gaps.forEach((gap, index) => {
        expect(gap).toBeGreaterThanOrEqual(configured[index] * 0.9);
      });

      // The failed set is for reading; recovery never asks Redis.
      vi.restoreAllMocks();
      expect(await reservations.sweepExpired()).toBe(1);
      expect(await statusOf(id)).toBe('EXPIRED');
    }, 45000);

    it('completes rather than fails when there is nothing to expire', async () => {
      const id = await reserve(4);

      await promoteExpiry(id);

      expect(
        await waitUntil(async () => (await jobStateOf(id)) === 'completed'),
      ).toBe(true);
      expect((await queue.getJob(`expire-${id}`))?.returnvalue).toBe(0);
      expect(await statusOf(id)).toBe('PENDING');
    }, 30000);
  });

  describe('scaling', () => {
    it('never runs more than five jobs at once', async () => {
      let inFlight = 0;
      let peak = 0;
      let finished = 0;

      vi.spyOn(reservations, 'expireIfDue').mockImplementation(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await sleep(200);
        inFlight -= 1;
        finished += 1;

        return false;
      });

      await queue.addBulk(
        Array.from({ length: 12 }, () => ({
          name: EXPIRE_RESERVATION,
          data: { reservationId: UNKNOWN_ID },
        })),
      );

      expect(await waitUntil(() => Promise.resolve(finished === 12))).toBe(
        true,
      );
      // Five, not twelve: the limit is reached and held.
      expect(peak).toBe(5);
    });

    // addBulk lands all six in one MULTI, so the worker sees both kinds waiting.
    it('runs a single expiry before a waiting sweep', async () => {
      const order: string[] = [];

      vi.spyOn(reservations, 'sweepExpired').mockImplementation(() => {
        order.push('sweep');

        return Promise.resolve(0);
      });
      vi.spyOn(reservations, 'expireIfDue').mockImplementation(() => {
        order.push('expire');

        return Promise.resolve(false);
      });

      await queue.addBulk([
        ...Array.from({ length: 3 }, () => ({
          name: SWEEP_EXPIRED,
          data: {},
          opts: { priority: SWEEP_PRIORITY },
        })),
        ...Array.from({ length: 3 }, () => ({
          name: EXPIRE_RESERVATION,
          data: { reservationId: UNKNOWN_ID },
          opts: { priority: EXPIRY_PRIORITY },
        })),
      ]);

      expect(await waitUntil(() => Promise.resolve(order.length === 6))).toBe(
        true,
      );
      expect(order).toEqual([
        'expire',
        'expire',
        'expire',
        'sweep',
        'sweep',
        'sweep',
      ]);
    });

    // Closes the suite's app mid-job, then boots a fresh one to read the result.
    it('lets the job in flight finish when the app closes', async () => {
      const id = await reserve(4);

      await backdate(id);

      const expireIfDue = reservations.expireIfDue.bind(reservations);
      let started = false;

      vi.spyOn(reservations, 'expireIfDue').mockImplementation(
        async (reservationId) => {
          started = true;
          await sleep(500);

          return expireIfDue(reservationId);
        },
      );

      await promoteExpiry(id);
      expect(await waitUntil(() => Promise.resolve(started))).toBe(true);

      await app.close();
      await boot();

      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    }, 30000);

    // A failure after the status UPDATE must take the UPDATE with it.
    it('leaves no half-expired reservation when the release fails', async () => {
      const poisoned = await publishedTier(100);
      const id = await reserve(5, poisoned);

      await backdate(id);
      await poison(poisoned);

      const failure = await reservations.expireIfDue(id).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(errorCode(failure)).toBe('23514');
      expect(await statusOf(id)).toBe('PENDING');
      expect(await availableOf(poisoned)).toBe(95);
    });
  });
});
```

## Shënime

- **Vendimet e pronarit (2026-10-24):** klienti `@confluentinc/kafka-javascript` (binare të gatshme për Windows x64 dhe Linux arm64, si `@node-rs/argon2`); konsumatorët janë planifikuesi i skadimit dhe projeksioni `ticket_type_sales` me inbox; mesazhet janë një zarf JSON i validuar me class-validator.
- **U hoqën:** `src/reservation/reservation-expiry.listener.ts` dhe varësia `@nestjs/event-emitter`. Dëgjuesi i skadimit u bë konsumator Kafka.
- **Semantika:** at-least-once. Offset-i bëhet commit vetëm pas trajtimit ose pas dead-letter-it; at-most-once do ta bënte commit para trajtimit. Exactly-once i Kafkës (transaksionet) nuk përdoret, sepse efektet bien në Postgres dhe Redis; dublikatat i ndal idempotenca: `jobId` te skadimi, inbox-i te projeksioni.
- **Relay-i:** një gabim i broker-it e ndal tufën pa numëruar prova; vetëm një mesazh që Kafka e refuzon vetë (`ERR_MSG_SIZE_TOO_LARGE`, `ERR_RECORD_LIST_TOO_LARGE`, `ERR_INVALID_MSG`, `ERR_INVALID_RECORD`) numërohet. Klasifikohet sipas `code`, sepse `retriable` vlen vetëm për prodhuesin transaksional.
- **Versionimi:** `PaymentCompleted` v2 shton `ticketTypeId` dhe `quantity`. Projeksioni e lexon v1 duke e plotësuar nga rezervimi (upcast). Një version i panjohur është poison.
- **Testet:** çdo app testi ka temat dhe grupet e veta nën `test-<uuid>.`; `test/kafka-global-setup.ts` i fshin pas suitave. Nest e shkruan `warn` te stdout, që Vitest nuk e tregon; vetëm `error` duket në log.
- **Ende e hapur:** inbox-i rritet pa pastrim; nëse Kafka mungon në boot, konsumatorët mbeten të ndalur deri në rinisje; askush nuk e lexon `ticket_type_sales` ende; `health` nuk e kontrollon Kafkën; asnjë modul nuk nxirret si shërbim më vete, sepse spec-u e kërkon vetëm me kufi dhe arsye konkrete.
