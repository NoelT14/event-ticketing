# Reset-i i fjalëkalimit me email (Faza 6, slice 6)

**Propozim, ende pa u zbatuar.** Kodi i plotë i çdo fajli, i ekzekutuar dhe i provuar në një kopje të repos me databazën e vet (2026-10-24). Pret rishikimin e pronarit. Shënimet janë në fund.

## 1. `backend/package.json`, varësitë e shtuara

```json
"nodemailer": "^10.1.7",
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

  mailpit:
    # Catches every email the backend sends and shows it in a web page; nothing leaves the machine.
    image: axllent/mailpit:v1.31.4
    container_name: event-ticketing-mailpit
    restart: unless-stopped
    ports:
      - "127.0.0.1:${SMTP_PORT}:1025"
      - "127.0.0.1:${MAILPIT_UI_PORT}:8025"
    healthcheck:
      test: ["CMD", "/mailpit", "readyz"]
      interval: 10s
      timeout: 5s
      retries: 10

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

# Mail. Mailpit catches every email in development: http://localhost:8025.
# MAILPIT_UI_PORT is used by Compose only.
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
MAILPIT_UI_PORT=8025
MAIL_FROM=no-reply@event-ticketing.local

# Where links in emails point. Never derived from a request's Host header.
FRONTEND_URL=http://localhost:5173

# How long a password reset link works.
PASSWORD_RESET_TTL_MINUTES=30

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
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUrl,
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

  @IsString()
  @IsNotEmpty()
  SMTP_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  SMTP_PORT: number;

  @IsEmail()
  MAIL_FROM: string;

  // Links in emails are built from this, never from a request's Host header.
  @IsUrl({
    protocols: ['http', 'https'],
    require_protocol: true,
    require_tld: false,
  })
  FRONTEND_URL: string;

  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(120)
  PASSWORD_RESET_TTL_MINUTES: number;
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

## 5. `backend/src/config/auth.config.ts`

```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const authConfig = registerAs('auth', () => ({
  jwtSecret: requiredEnv('JWT_SECRET'),
  accessTtlSeconds: Number(requiredEnv('JWT_ACCESS_TTL_SECONDS')),
  refreshTtlDays: Number(requiredEnv('REFRESH_TOKEN_TTL_DAYS')),
  passwordResetTtlMinutes: Number(requiredEnv('PASSWORD_RESET_TTL_MINUTES')),
}));
```

## 6. `backend/src/config/mail.config.ts`

```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const mailConfig = registerAs('mail', () => ({
  smtpHost: requiredEnv('SMTP_HOST'),
  smtpPort: Number(requiredEnv('SMTP_PORT')),
  from: requiredEnv('MAIL_FROM'),
  frontendUrl: requiredEnv('FRONTEND_URL'),
}));
```

## 7. `backend/db/migrations/20261024151736_create_password_reset_tokens.cjs`

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('password_reset_tokens', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table
      .uuid('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');

    // SHA-256 hex of the token in the email. The plain value is never stored.
    table.text('token_hash').notNullable();
    table.unique(['token_hash'], {
      indexName: 'password_reset_tokens_token_hash_unique',
    });

    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.timestamp('used_at', { useTz: true }).nullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['user_id'], 'password_reset_tokens_user_id_index');
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.schema.dropTable('password_reset_tokens');
};
```

## 8. `backend/src/mail/mail.service.ts`

```ts
import {
  Inject,
  Injectable,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  createTransport,
  type SMTPSentMessageInfo,
  type SMTPTransportOptions,
  type Transporter,
} from 'nodemailer';
import { mailConfig } from '../config/mail.config.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

// Nodemailer's defaults wait up to 10 minutes on a silent server.
const SMTP_TIMEOUT_MS = 10_000;

@Injectable()
export class MailService implements OnApplicationShutdown {
  private readonly transporter: Transporter<
    SMTPSentMessageInfo,
    SMTPTransportOptions
  >;

  constructor(
    @Inject(mailConfig.KEY)
    private readonly config: ConfigType<typeof mailConfig>,
  ) {
    this.transporter = createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      // Plain SMTP to Mailpit on loopback; Phase 12 adds the provider's TLS and credentials.
      secure: false,
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
    });
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.transporter.sendMail({ from: this.config.from, ...mail });
  }

  onApplicationShutdown(): void {
    this.transporter.close();
  }
}
```

## 9. `backend/src/mail/mail.module.ts`

```ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { mailConfig } from '../config/mail.config.js';
import { MailService } from './mail.service.js';

@Module({
  imports: [ConfigModule.forFeature(mailConfig)],
  providers: [MailService],
  exports: [MailService],
})
export class MailModule {}
```

## 10. `backend/src/auth/opaque-token.ts`

```ts
import { createHash, randomBytes } from 'node:crypto';

export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

// SHA-256, not argon2: this is 256 bits of entropy, not a guessable password.
export function hashOpaqueToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
```

## 11. `backend/src/auth/refresh-token.service.ts`

```ts
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { authConfig } from '../config/auth.config.js';
import { generateOpaqueToken, hashOpaqueToken } from './opaque-token.js';
import { RefreshToken } from './refresh-token.entity.js';

export interface IssuedRefreshToken {
  value: string;
  expiresAt: Date;
}

export type RotationOutcome =
  | { kind: 'rotated'; userId: string; refreshToken: IssuedRefreshToken }
  | { kind: 'invalid' }
  | { kind: 'reuse' };

@Injectable()
export class RefreshTokenService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
  ) { }

  async issueForNewSession(userId: string): Promise<IssuedRefreshToken> {
    return this.create(this.dataSource.manager, userId, randomUUID());
  }

  async rotate(presented: string): Promise<RotationOutcome> {
    const tokenHash = hashOpaqueToken(presented);

    return this.dataSource.transaction<RotationOutcome>(async (manager) => {
      const repository = manager.getRepository(RefreshToken);

      // FOR UPDATE: serialises concurrent refreshes of the same token, so two
      // callers cannot both read it as unused and both rotate it.
      const existing = await repository.findOne({
        where: { tokenHash },
        lock: { mode: 'pessimistic_write' },
      });

      if (existing === null) {
        return { kind: 'invalid' };
      }

      if (existing.revokedAt !== null) {
        // Consumed already, and presented again: two parties hold this token.
        await repository.update(
          { familyId: existing.familyId, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );

        return { kind: 'reuse' };
      }

      if (existing.expiresAt.getTime() <= Date.now()) {
        return { kind: 'invalid' };
      }

      await repository.update({ id: existing.id }, { revokedAt: new Date() });

      const refreshToken = await this.create(
        manager,
        existing.userId,
        existing.familyId,
      );

      return { kind: 'rotated', userId: existing.userId, refreshToken };
    });
  }

  async revokeFamily(presented: string): Promise<void> {
    const repository = this.dataSource.getRepository(RefreshToken);

    const existing = await repository.findOne({
      where: { tokenHash: hashOpaqueToken(presented) },
    });

    if (existing === null) {
      return;
    }

    await repository.update(
      { familyId: existing.familyId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  async revokeAllForUser(manager: EntityManager, userId: string): Promise<void> {
    await manager
      .getRepository(RefreshToken)
      .update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  private async create(
    manager: EntityManager,
    userId: string,
    familyId: string,
  ): Promise<IssuedRefreshToken> {
    const value = generateOpaqueToken();
    const expiresAt = new Date(
      Date.now() + this.auth.refreshTtlDays * 24 * 60 * 60 * 1000,
    );

    await manager.getRepository(RefreshToken).insert({
      userId,
      familyId,
      tokenHash: hashOpaqueToken(value),
      expiresAt,
    });

    return { value, expiresAt };
  }

  async purgeExpired(): Promise<number> {
    const { affected } = await this.dataSource.getRepository(RefreshToken)
      .createQueryBuilder().delete()
      .where('expires_at < now()')
      .execute()

    return affected ?? 0;
  }
}
```

## 12. `backend/src/auth/password-reset-token.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../users/user.entity.js';

@Entity('password_reset_tokens')
export class PasswordResetToken {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @Column({ type: 'text', unique: true })
  tokenHash: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 13. `backend/src/auth/password-reset.constants.ts`

```ts
export const PASSWORD_RESET_QUEUE = 'password-reset';
export const SEND_RESET_LINK = 'send-reset-link';

// One email per address per minute, however many clients ask.
export const RESET_EMAIL_COOLDOWN_MS = 60_000;
export const QUEUE_ADD_TIMEOUT_MS = 1000;

export interface PasswordResetJob {
  email: string;
}
```

## 14. `backend/src/auth/dto/request-password-reset.dto.ts`

```ts
import { Transform } from 'class-transformer';
import { IsEmail, MaxLength } from 'class-validator';

export class RequestPasswordResetDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email: string;
}
```

## 15. `backend/src/auth/dto/confirm-password-reset.dto.ts`

```ts
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../password-policy.js';

export class ConfirmPasswordResetDto {
  // 32 bytes in base64url: anything else cannot be a token we issued.
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'token is not a reset token' })
  token: string;

  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @MaxLength(MAX_PASSWORD_LENGTH)
  password: string;
}
```

## 16. `backend/src/auth/password-reset.service.ts`

```ts
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { createHash } from 'node:crypto';
import { DataSource, LessThan } from 'typeorm';
import { authConfig } from '../config/auth.config.js';
import { mailConfig } from '../config/mail.config.js';
import { MailService } from '../mail/mail.service.js';
import { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { generateOpaqueToken, hashOpaqueToken } from './opaque-token.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJob,
  QUEUE_ADD_TIMEOUT_MS,
  RESET_EMAIL_COOLDOWN_MS,
  SEND_RESET_LINK,
} from './password-reset.constants.js';
import { PasswordService } from './password.service.js';
import { RefreshTokenService } from './refresh-token.service.js';

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectQueue(PASSWORD_RESET_QUEUE)
    private readonly queue: Queue<PasswordResetJob>,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
    @Inject(mailConfig.KEY)
    private readonly mail: ConfigType<typeof mailConfig>,
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly mailService: MailService,
  ) {}

  // Only queues the address: every address costs the same work and gets the same answer.
  async request(email: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;

    // ioredis holds commands while Redis is down, so add() alone never settles.
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `queue.add timed out after ${String(QUEUE_ADD_TIMEOUT_MS)} ms`,
            ),
          ),
        QUEUE_ADD_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([
        this.queue.add(
          SEND_RESET_LINK,
          { email },
          {
            // Hashed: the address stays out of the Redis key.
            deduplication: {
              id: createHash('sha256').update(email).digest('hex'),
              ttl: RESET_EMAIL_COOLDOWN_MS,
            },
          },
        ),
        timedOut,
      ]);
    } catch (error) {
      this.logger.error(
        'Could not queue a password reset',
        error instanceof Error ? error.stack : String(error),
      );

      // Nothing was done yet, so failing is honest, and it is the same 503 for every address.
      throw new ServiceUnavailableException(
        'Password reset is unavailable, try again shortly',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // Runs in the worker. False when no account uses the address.
  async sendLink(email: string): Promise<boolean> {
    const user = await this.usersService.findByEmail(email);

    if (user === null) {
      return false;
    }

    const token = generateOpaqueToken();

    await this.dataSource.transaction(async (manager) => {
      const tokens = manager.getRepository(PasswordResetToken);

      // Only the newest link works: asking again kills every earlier one.
      await tokens.delete({ userId: user.id });
      await tokens.insert({
        userId: user.id,
        tokenHash: hashOpaqueToken(token),
        expiresAt: new Date(
          Date.now() + this.auth.passwordResetTtlMinutes * 60 * 1000,
        ),
      });
    });

    const link = new URL('/reset-password', this.mail.frontendUrl);

    // A fragment never reaches a server: not in access logs, not in a Referer header.
    link.hash = `token=${token}`;

    // After the commit. A failed send is retried with a fresh token, which kills this one.
    await this.mailService.send({
      to: user.email,
      subject: 'Reset your password',
      text: [
        'Someone asked to reset the password of the account registered with this address.',
        '',
        `Open this link within ${String(this.auth.passwordResetTtlMinutes)} minutes to choose a new password:`,
        link.toString(),
        '',
        'If it was not you, ignore this email. Your password stays as it is.',
      ].join('\n'),
    });

    return true;
  }

  async confirm(token: string, password: string): Promise<void> {
    // Before the transaction: argon2 is slow and must not hold a connection open.
    const passwordHash = await this.passwordService.hash(password);

    const owner = await this.dataSource.transaction(async (manager) => {
      // One statement decides, so a used, expired or unknown token and a lost race all match nothing.
      const { raw } = await manager
        .createQueryBuilder()
        .update(PasswordResetToken)
        .set({ usedAt: new Date() })
        .where('token_hash = :tokenHash', {
          tokenHash: hashOpaqueToken(token),
        })
        .andWhere('used_at IS NULL')
        .andWhere('expires_at > :now', { now: new Date() })
        .returning('user_id')
        .execute();
      const rows: { user_id: string }[] = raw;
      const userId = rows[0]?.user_id;

      if (userId === undefined) {
        return null;
      }

      await manager.getRepository(User).update({ id: userId }, { passwordHash });

      // Every session ends, the owner's and a thief's alike.
      await this.refreshTokenService.revokeAllForUser(manager, userId);

      return userId;
    });

    // One message for every cause, so a caller learns nothing about the token.
    if (owner === null) {
      throw new BadRequestException('Invalid or expired reset link');
    }
  }

  async purgeExpired(): Promise<number> {
    const { affected } = await this.dataSource
      .getRepository(PasswordResetToken)
      .delete({ expiresAt: LessThan(new Date()) });

    return affected ?? 0;
  }
}
```

## 17. `backend/src/auth/password-reset.processor.ts`

```ts
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJob,
  SEND_RESET_LINK,
} from './password-reset.constants.js';
import { PasswordResetService } from './password-reset.service.js';

@Processor(PASSWORD_RESET_QUEUE, { concurrency: 2 })
export class PasswordResetProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(PasswordResetProcessor.name);

  constructor(private readonly passwordReset: PasswordResetService) {
    super();
  }

  async process(job: Job<PasswordResetJob>): Promise<{ sent: boolean }> {
    if (job.name !== SEND_RESET_LINK) {
      throw new Error(`Unknown job ${job.name}`);
    }

    return { sent: await this.passwordReset.sendLink(job.data.email) };
  }

  // The job id, not the address: an email address does not belong in a log.
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(
      `${job?.name ?? 'unknown'} ${String(job?.id)} failed on attempt ${String(job?.attemptsMade)}`,
      error.stack,
    );
  }

  // Let a send in flight finish instead of being cut off mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

## 18. `backend/src/auth/auth.controller.ts`

```ts
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { IssuedAccessToken } from './access-token.service.js';
import { AuthService } from './auth.service.js';
import { CurrentUserId } from './current-user-id.decorator.js';
import { StrictRateLimit } from '../rate-limit/strict-rate-limit.decorator.js';
import { ConfirmPasswordResetDto } from './dto/confirm-password-reset.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto.js';
import type { UserResponse } from './dto/user.response.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordResetService } from './password-reset.service.js';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from './refresh-cookie.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordResetService: PasswordResetService,
  ) { }

  @Post('register')
  @StrictRateLimit()
  async register(@Body() registerDto: RegisterDto): Promise<UserResponse> {
    return this.authService.register(registerDto);
  }

  // 200, not Nest's default 201: login creates nothing.
  @Post('login')
  @StrictRateLimit()
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedAccessToken> {
    const session = await this.authService.login(loginDto);

    setRefreshCookie(response, session.refreshToken);

    return session.accessToken;
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedAccessToken> {
    const session = await this.authService.refresh(readRefreshCookie(request));

    setRefreshCookie(response, session.refreshToken);

    return session.accessToken;
  }

  // Idempotent: 204 whether or not a usable cookie arrived.
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logout(readRefreshCookie(request));

    clearRefreshCookie(response);
  }

  // 202 for every address, known or not: the answer never reveals an account.
  @Post('password-reset')
  @StrictRateLimit()
  @HttpCode(HttpStatus.ACCEPTED)
  async requestPasswordReset(
    @Body() requestDto: RequestPasswordResetDto,
  ): Promise<void> {
    await this.passwordResetService.request(requestDto.email);
  }

  @Post('password-reset/confirm')
  @StrictRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  async confirmPasswordReset(
    @Body() confirmDto: ConfirmPasswordResetDto,
  ): Promise<void> {
    await this.passwordResetService.confirm(
      confirmDto.token,
      confirmDto.password,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUserId() userId: string): Promise<UserResponse> {
    return this.authService.me(userId);
  }
}
```

## 19. `backend/src/auth/auth.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authConfig } from '../config/auth.config.js';
import { mailConfig } from '../config/mail.config.js';
import { MailModule } from '../mail/mail.module.js';
import { UsersModule } from '../users/users.module.js';
import { AccessTokenService } from './access-token.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import { PASSWORD_RESET_QUEUE } from './password-reset.constants.js';
import { PasswordResetProcessor } from './password-reset.processor.js';
import { PasswordResetService } from './password-reset.service.js';
import { PasswordService } from './password.service.js';
import { RefreshToken } from './refresh-token.entity.js';
import { RefreshTokenService } from './refresh-token.service.js';
import { RolesGuard } from './roles.guard.js';

@Module({
  imports: [
    UsersModule,
    MailModule,
    ConfigModule.forFeature(authConfig),
    ConfigModule.forFeature(mailConfig),
    TypeOrmModule.forFeature([RefreshToken, PasswordResetToken]),
    // The root defaults: three attempts with exponential backoff, a bounded history.
    BullModule.registerQueue({ name: PASSWORD_RESET_QUEUE }),

    JwtModule.registerAsync({
      inject: [authConfig.KEY],
      useFactory: (auth: ConfigType<typeof authConfig>): JwtModuleOptions => ({
        secret: auth.jwtSecret,
        signOptions: {
          algorithm: 'HS256',
          expiresIn: auth.accessTtlSeconds,
        },
        verifyOptions: {
          // Pinned: without this the token's own alg header is trusted.
          algorithms: ['HS256'],
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    AccessTokenService,
    RefreshTokenService,
    PasswordResetService,
    PasswordResetProcessor,
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [JwtAuthGuard, RolesGuard, AccessTokenService, UsersModule, RefreshTokenService, PasswordResetService],
})
export class AuthModule { }
```

## 20. `backend/src/queue/maintenance.processor.ts`

```ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PasswordResetService } from '../auth/password-reset.service.js';
import { RefreshTokenService } from '../auth/refresh-token.service.js';
import { MAINTENANCE_QUEUE, PURGE_EXPIRED_TOKENS } from './queue.constants.js';

// Low concurrency: each job holds a pooled connection shared with HTTP traffic.
@Processor(MAINTENANCE_QUEUE, { concurrency: 2 })
export class MaintenanceProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(
    private readonly refreshTokenService: RefreshTokenService,
    private readonly passwordResetService: PasswordResetService,
  ) {
    super();
  }

  async process(job: Job): Promise<{ deleted: number; resetTokens: number }> {
    if (job.name !== PURGE_EXPIRED_TOKENS) {
      throw new Error(`Unknown job ${job.name}`);
    }

    const deleted = await this.refreshTokenService.purgeExpired();
    const resetTokens = await this.passwordResetService.purgeExpired();

    this.logger.log(
      `Purged ${String(deleted)} expired refresh tokens and ${String(resetTokens)} reset tokens`,
    );

    return { deleted, resetTokens };
  }

  // Let an in-flight job finish instead of being killed mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

## 21. `backend/src/app.module.ts`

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
import { mailConfig } from './config/mail.config.js';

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

      load: [
        appConfig,
        databaseConfig,
        authConfig,
        redisConfig,
        kafkaConfig,
        mailConfig,
      ],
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

## 22. `backend/src/auth/access-token.service.spec.ts`

```ts
import { JwtService } from '@nestjs/jwt';
import { AccessTokenService } from './access-token.service.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';

function buildService(secret = SECRET): {
  service: AccessTokenService;
  jwtService: JwtService;
} {
  const jwtService = new JwtService({
    secret,
    signOptions: { algorithm: 'HS256', expiresIn: 900 },
    verifyOptions: { algorithms: ['HS256'] },
  });

  const service = new AccessTokenService(jwtService, {
    jwtSecret: secret,
    accessTtlSeconds: 900,
    refreshTtlDays: 7,
    passwordResetTtlMinutes: 30,
  });

  return { service, jwtService };
}

function encodeSegment(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('AccessTokenService', () => {
  it('issues a token whose subject is the user id', async () => {
    const { service } = buildService();

    const issued = await service.issue('user-1');
    const payload = await service.verify(issued.accessToken);

    expect(payload.sub).toBe('user-1');
    expect(issued.expiresIn).toBe(900);
  });

  it('rejects a token signed with a different secret', async () => {
    const { service } = buildService();
    const other = buildService('a-completely-different-secret-32-chars');

    const issued = await other.service.issue('user-1');

    await expect(service.verify(issued.accessToken)).rejects.toThrow();
  });

  it('rejects a tampered payload', async () => {
    const { service } = buildService();
    const issued = await service.issue('user-1');

    const [header, , signature] = issued.accessToken.split('.');
    const forged = encodeSegment({ sub: 'someone-else' });

    await expect(
      service.verify(`${header}.${forged}.${signature}`),
    ).rejects.toThrow();
  });

  // Fails if `algorithms` is ever removed from verifyOptions.
  it('rejects an unsigned token claiming alg: none', async () => {
    const { service } = buildService();

    const header = encodeSegment({ alg: 'none', typ: 'JWT' });
    const payload = encodeSegment({ sub: 'attacker' });

    await expect(service.verify(`${header}.${payload}.`)).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const { service, jwtService } = buildService();

    const expired = await jwtService.signAsync(
      { sub: 'user-1' },
      { expiresIn: -10 },
    );

    await expect(service.verify(expired)).rejects.toThrow();
  });

  it('rejects a validly signed token with no subject', async () => {
    const { service, jwtService } = buildService();

    const noSubject = await jwtService.signAsync({ role: 'ADMIN' });

    await expect(service.verify(noSubject)).rejects.toThrow();
  });
});
```

## 23. `backend/test/support/mailpit.ts`

```ts
import { requiredEnv } from '../../src/config/required-env.js';

export interface MailpitMessage {
  ID: string;
  Subject: string;
}

interface MailpitSearch {
  messages: MailpitMessage[];
}

interface MailpitDetail {
  Text: string;
}

// Mailpit's HTTP API, the one its own web page uses. The port comes from .env, loaded by the app.
function api(path: string): string {
  return `http://127.0.0.1:${requiredEnv('MAILPIT_UI_PORT')}/api/v1${path}`;
}

function searchTo(address: string): string {
  return `/search?query=${encodeURIComponent(`to:"${address}"`)}`;
}

export async function emailsTo(address: string): Promise<MailpitMessage[]> {
  const response = await fetch(api(searchTo(address)));
  const body = (await response.json()) as MailpitSearch;

  return body.messages;
}

export async function textOf(message: MailpitMessage): Promise<string> {
  const response = await fetch(api(`/message/${message.ID}`));
  const body = (await response.json()) as MailpitDetail;

  return body.Text;
}

export async function deleteEmailsTo(address: string): Promise<void> {
  await fetch(api(searchTo(address)), { method: 'DELETE' });
}

export function resetTokenIn(text: string): string {
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(text)?.[1];

  if (token === undefined) {
    throw new Error(`No reset link in: ${text}`);
  }

  return token;
}
```

## 24. `backend/test/password-reset.e2e-spec.ts`

```ts
import { getQueueToken } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Job, Queue } from 'bullmq';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJob,
} from '../src/auth/password-reset.constants.js';
import { PasswordResetService } from '../src/auth/password-reset.service.js';
import { mailConfig } from '../src/config/mail.config.js';
import { MailService } from '../src/mail/mail.service.js';
import { MaintenanceProcessor } from '../src/queue/maintenance.processor.js';
import { PURGE_EXPIRED_TOKENS } from '../src/queue/queue.constants.js';
import { createTestApp } from './create-test-app.js';
import {
  deleteEmailsTo,
  emailsTo,
  resetTokenIn,
  textOf,
} from './support/mailpit.js';
import { closeTransactions, openTransactions } from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const NEW_PASSWORD = 'a-brand-new-password';
const REFUSED = 'Invalid or expired reset link';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// Truncates the users table, which cascades to both token tables.
describe('Password reset (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let queue: Queue<PasswordResetJob>;
  let passwordReset: PasswordResetService;
  let mail: MailService;

  // A fresh address per test: the one-a-minute cooldown outlives a test.
  let email: string;
  let addresses: string[];

  function newAddress(): string {
    const address = `reset-${randomUUID()}@example.com`;

    addresses.push(address);

    return address;
  }

  async function register(address = email): Promise<void> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: address, password: PASSWORD })
      .expect(201);
  }

  function login(password: string): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password });
  }

  function requestReset(address = email): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/auth/password-reset')
      .send({ email: address });
  }

  function confirm(token: string, password = NEW_PASSWORD): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/confirm')
      .send({ token, password });
  }

  // Under the 5 s test timeout, so a missing email fails as an assertion, not a timeout.
  async function waitUntil(
    check: () => Promise<boolean>,
    timeoutMs = 4000,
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

  async function jobsFor(address: string): Promise<Job<PasswordResetJob>[]> {
    const jobs = await queue.getJobs([
      'waiting',
      'delayed',
      'active',
      'completed',
      'failed',
    ]);

    return jobs.filter((job) => job.data.email === address);
  }

  // What the worker reported once this address's job completed.
  async function jobResult(address = email): Promise<unknown> {
    let finished: Job<PasswordResetJob> | undefined;

    await waitUntil(async () => {
      const jobs = await jobsFor(address);

      finished = jobs.find((job) => job.finishedOn !== undefined);

      return finished !== undefined;
    });

    return finished?.returnvalue;
  }

  // The text of the newest of `count` emails to this address.
  async function emailText(address = email, count = 1): Promise<string> {
    expect(
      await waitUntil(async () => (await emailsTo(address)).length >= count),
    ).toBe(true);

    const [newest] = await emailsTo(address);

    return textOf(newest);
  }

  async function linkFor(address = email): Promise<string> {
    await requestReset(address).expect(202);

    return resetTokenIn(await emailText(address));
  }

  async function countOf(table: string): Promise<number> {
    const rows: { count: string }[] = await dataSource.query(
      `SELECT count(*) FROM ${table}`,
    );

    return Number(rows[0].count);
  }

  async function lockWaiters(): Promise<number> {
    const rows: { count: string }[] = await dataSource.query(
      `SELECT count(*) FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );

    return Number(rows[0].count);
  }

  // The app's clock, which is the one the service compares against.
  async function expire(address: string): Promise<void> {
    await dataSource.query(
      `UPDATE password_reset_tokens SET expires_at = $1
        WHERE user_id = (SELECT id FROM users WHERE email = $2)`,
      [new Date(Date.now() - 1000), address],
    );
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    queue = app.get<Queue<PasswordResetJob>>(
      getQueueToken(PASSWORD_RESET_QUEUE),
    );
    passwordReset = app.get(PasswordResetService);
    mail = app.get(MailService);
  });

  beforeEach(async () => {
    addresses = [];
    email = newAddress();

    await dataSource.query('TRUNCATE TABLE users CASCADE');
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    for (const address of addresses) {
      await deleteEmailsTo(address);
    }
  });

  afterAll(async () => {
    await queue.drain(true);
    await app.close();
  });

  describe('requesting a link', () => {
    it('answers 202 and emails a link whose token is stored only as a hash', async () => {
      await register();

      const response = await requestReset().expect(202);

      expect(response.body).toEqual({});

      const text = await emailText();
      const token = resetTokenIn(text);
      const { frontendUrl } = app.get<ConfigType<typeof mailConfig>>(
        mailConfig.KEY,
      );

      expect(text).toContain(`${frontendUrl}/reset-password#token=${token}`);
      expect(text).toContain('within 30 minutes');
      expect(
        await dataSource.query('SELECT token_hash FROM password_reset_tokens'),
      ).toEqual([{ token_hash: sha256(token) }]);

      // The queue carries the address, never a token.
      expect((await jobsFor(email)).map((job) => job.data)).toEqual([
        { email },
      ]);
    });

    it('answers 202 for an unknown address too, and sends nothing', async () => {
      const unknown = newAddress();

      const response = await requestReset(unknown).expect(202);

      expect(response.body).toEqual({});
      expect(await jobResult(unknown)).toEqual({ sent: false });
      expect(await emailsTo(unknown)).toEqual([]);
      expect(await countOf('password_reset_tokens')).toBe(0);
    });

    it('sends one email per address however often it is asked', async () => {
      await register();

      await requestReset().expect(202);
      await requestReset().expect(202);
      await requestReset().expect(202);

      expect(await jobResult()).toEqual({ sent: true });
      expect(await jobsFor(email)).toHaveLength(1);
      expect(await emailsTo(email)).toHaveLength(1);
    });

    it('answers 503 the same way for every address when the queue does not answer', async () => {
      await register();

      vi.spyOn(queue, 'add').mockReturnValue(new Promise<never>(() => undefined));

      const known = await requestReset().expect(503);
      const unknown = await requestReset(newAddress()).expect(503);

      expect(known.body.message).toBe(unknown.body.message);
    });

    it('rejects something that is not an email address', async () => {
      await requestReset('not-an-email').expect(400);
    });
  });

  describe('confirming', () => {
    it('sets the new password: the old one stops working, the new one signs in', async () => {
      await register();

      await confirm(await linkFor()).expect(204);

      await login(PASSWORD).expect(401);
      await login(NEW_PASSWORD).expect(200);
    });

    it('ends every session of the account', async () => {
      await register();

      const sessions = [
        await login(PASSWORD).expect(200),
        await login(PASSWORD).expect(200),
      ].map((response) => {
        const raw = response.headers['set-cookie'];
        const cookies = Array.isArray(raw) ? raw : [raw];

        return String(cookies[0]).split(';')[0];
      });

      await confirm(await linkFor()).expect(204);

      for (const cookie of sessions) {
        await request(app.getHttpServer())
          .post('/api/v1/auth/refresh')
          .set('Cookie', cookie)
          .expect(401);
      }
    });

    it('works once', async () => {
      await register();

      const token = await linkFor();

      await confirm(token).expect(204);

      const second = await confirm(token, 'yet-another-password').expect(400);

      expect(second.body.message).toBe(REFUSED);
      await login(NEW_PASSWORD).expect(200);
    });

    it('refuses an expired link and leaves the password alone', async () => {
      await register();

      const token = await linkFor();

      await expire(email);

      const response = await confirm(token).expect(400);

      expect(response.body.message).toBe(REFUSED);
      await login(PASSWORD).expect(200);
    });

    it('refuses a token it never issued, with the same answer', async () => {
      const response = await confirm(
        randomBytes(32).toString('base64url'),
      ).expect(400);

      expect(response.body.message).toBe(REFUSED);
    });

    it('lets exactly one of many concurrent confirmations through', async () => {
      await register();

      const token = await linkFor();
      const [holder] = await openTransactions(dataSource, 1);
      let statuses: number[] = [];

      try {
        // Every confirmation queues behind this lock, so all of them reach the row at once.
        await holder.query('SELECT id FROM password_reset_tokens FOR UPDATE');

        const pending = Array.from(
          { length: 5 },
          async () => (await confirm(token)).status,
        );

        expect(await waitUntil(async () => (await lockWaiters()) === 5)).toBe(
          true,
        );
        await holder.rollbackTransaction();
        statuses = await Promise.all(pending);
      } finally {
        await closeTransactions([holder]);
      }

      expect(statuses.filter((status) => status === 204)).toHaveLength(1);
      expect(statuses.filter((status) => status === 400)).toHaveLength(4);
    });

    it('keeps the link when the new password breaks the policy', async () => {
      await register();

      const token = await linkFor();
      const response = await confirm(token, 'short').expect(400);

      expect(response.body.details[0].field).toBe('password');
      await confirm(token).expect(204);
    });

    it('honours only the newest link', async () => {
      await register();

      await passwordReset.sendLink(email);
      const older = resetTokenIn(await emailText(email, 1));

      await passwordReset.sendLink(email);
      const newer = resetTokenIn(await emailText(email, 2));

      expect(newer).not.toBe(older);
      await confirm(older).expect(400);
      await confirm(newer).expect(204);
    });
  });

  describe('the job', () => {
    it('retries a failed send with a fresh link, and that link works', async () => {
      await register();

      vi.spyOn(mail, 'send').mockRejectedValueOnce(new Error('SMTP down'));

      await requestReset().expect(202);

      expect(await jobResult()).toEqual({ sent: true });

      const token = resetTokenIn(await emailText());

      expect(await emailsTo(email)).toHaveLength(1);
      expect(await countOf('password_reset_tokens')).toBe(1);
      await confirm(token).expect(204);
    });
  });

  describe('purge', () => {
    it('the hourly maintenance job removes expired links and keeps live ones', async () => {
      const expired = newAddress();

      await register();
      await register(expired);
      await passwordReset.sendLink(email);
      await passwordReset.sendLink(expired);
      await expire(expired);

      const result = await app
        .get(MaintenanceProcessor)
        .process({ name: PURGE_EXPIRED_TOKENS } as Job);

      expect(result.resetTokens).toBe(1);
      expect(
        await dataSource.query(
          'SELECT u.email FROM password_reset_tokens t JOIN users u ON u.id = t.user_id',
        ),
      ).toEqual([{ email }]);
    });
  });
});
```

## 25. `frontend/src/api/auth.ts`

```ts
import { apiGet, apiPost } from './client';
import type { AccessTokenResponse, UserResponse } from './types';

export interface Credentials {
  email: string;
  password: string;
}

export function login(credentials: Credentials): Promise<AccessTokenResponse> {
  return apiPost<AccessTokenResponse>('/auth/login', {
    body: credentials,
    retryOnUnauthorized: false,
  });
}

export function register(credentials: Credentials): Promise<UserResponse> {
  return apiPost<UserResponse>('/auth/register', { body: credentials, retryOnUnauthorized: false });
}

export function logout(): Promise<void> {
  return apiPost<void>('/auth/logout', { retryOnUnauthorized: false });
}

export function fetchMe(signal?: AbortSignal): Promise<UserResponse> {
  return apiGet<UserResponse>('/auth/me', { signal });
}

export function requestPasswordReset(email: string): Promise<void> {
  return apiPost<void>('/auth/password-reset', { body: { email }, retryOnUnauthorized: false });
}

export function confirmPasswordReset(token: string, password: string): Promise<void> {
  return apiPost<void>('/auth/password-reset/confirm', { body: { token, password }, retryOnUnauthorized: false });
}
```

## 26. `frontend/src/pages/ForgotPasswordPage.tsx`

```tsx
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { requestPasswordReset } from '../api/auth';
import { describeError, fieldErrors } from '../api/errors';
import { AuthCard } from '../components/AuthCard';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        await requestPasswordReset(email);
        // The same sentence for every address: the server never says whether an account exists.
        setOutcome({ kind: 'ok', text: 'If an account uses that address, a reset link is on its way. Check your inbox.' });
      } catch (caught: unknown) {
        setErrors(fieldErrors(caught));
        setOutcome({ kind: 'bad', text: describeError(caught) });
      }
    });
  }

  return (
    <AuthCard
      title="Reset your password"
      subtitle="Enter your email and we will send you a link to choose a new password."
      footer={
        <>
          Remembered it? <Link to="/login">Sign in</Link>
        </>
      }
    >
      <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <OutcomeMessage outcome={outcome} />
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          value={email}
          error={errors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? (
            <>
              <Spinner />
              Sending…
            </>
          ) : (
            'Send reset link'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
```

## 27. `frontend/src/pages/ResetPasswordPage.tsx`

```tsx
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { confirmPasswordReset } from '../api/auth';
import { describeError, fieldErrors, isStatus } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { AuthCard } from '../components/AuthCard';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

const DEAD_LINK = 'This reset link is invalid, already used or expired. Ask for a new one.';

function tokenIn(hash: string): string | null {
  const token = new URLSearchParams(hash.slice(1)).get('token');

  return token === null || token === '' ? null : token;
}

export function ResetPasswordPage() {
  const { state, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // Read once; the effect below then drops it from the address bar and the history entry.
  const [token] = useState(() => tokenIn(location.hash));
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(token === null ? { kind: 'bad', text: DEAD_LINK } : null);
  const { busy, run } = useAction();

  useEffect(() => {
    if (location.hash !== '') {
      void navigate(location.pathname, { replace: true });
    }
  }, [location.hash, location.pathname, navigate]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (token === null) {
      return;
    }

    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        await confirmPasswordReset(token, password);

        // The server ended every session of the account, this tab's included.
        if (state.status === 'authenticated') {
          await logout();
        }

        await navigate('/login', { state: { notice: 'Password changed. Sign in with the new one.' } });
      } catch (caught: unknown) {
        const fields = fieldErrors(caught);

        setErrors(fields);
        // A 400 that is not about the password is the server's one refusal: the link is dead.
        setOutcome({
          kind: 'bad',
          text: isStatus(caught, 400) && fields.password === undefined ? DEAD_LINK : describeError(caught),
        });
      }
    });
  }

  return (
    <AuthCard
      title="Choose a new password"
      subtitle="Every device signed in to this account will be signed out."
      footer={
        <>
          Need a new link? <Link to="/forgot-password">Ask again</Link>
        </>
      }
    >
      <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <OutcomeMessage outcome={outcome} />
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
          hint="At least 12 characters."
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || token === null}>
          {busy ? (
            <>
              <Spinner />
              Saving…
            </>
          ) : (
            'Set new password'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
```

## 28. `frontend/src/pages/LoginPage.tsx`

```tsx
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { describeError, fieldErrors, isStatus } from '../api/errors';
import { RestoringSession } from '../auth/RequireAuth';
import { AuthCard } from '../components/AuthCard';
import { useAuth } from '../auth/useAuth';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

interface LoginLocationState {
  from?: string;
  email?: string;
  notice?: string;
}

function readState(state: unknown): LoginLocationState {
  if (typeof state !== 'object' || state === null) {
    return {};
  }

  const candidate = state as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

  return { from: text(candidate.from), email: text(candidate.email), notice: text(candidate.notice) };
}

export function LoginPage() {
  const { state, login } = useAuth();
  const location = useLocation();
  const incoming = readState(location.state);
  const [email, setEmail] = useState(incoming.email ?? '');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(
    incoming.notice === undefined ? null : { kind: 'ok', text: incoming.notice },
  );
  const { busy, run } = useAction();

  // Only same-app paths, so a crafted link cannot bounce the user off-site.
  const target = incoming.from?.startsWith('/') === true && !incoming.from.startsWith('//') ? incoming.from : '/';

  if (state.status === 'restoring') {
    return <RestoringSession />;
  }

  if (state.status === 'authenticated') {
    return <Navigate to={target} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        // On success the auth state flips and the <Navigate> above redirects.
        await login({ email, password });
      } catch (caught: unknown) {
        setErrors(fieldErrors(caught));
        // The server's single message on purpose: being more specific enables account enumeration.
        setOutcome({ kind: 'bad', text: isStatus(caught, 401) ? caught.message : describeError(caught) });
      }
    });
  }

  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back. Sign in to hold and pay for tickets."
      footer={
        <>
          New here?{' '}
          <Link to="/register" state={location.state}>
            Create an account
          </Link>
          {' · '}
          <Link to="/forgot-password">Forgot your password?</Link>
        </>
      }
    >
      <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <OutcomeMessage outcome={outcome} />
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          value={email}
          error={errors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? (
            <>
              <Spinner />
              Signing in…
            </>
          ) : (
            'Sign in'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
```

## 29. `frontend/src/router.tsx`

```tsx
import { createBrowserRouter } from 'react-router';
import { RequireAuth, RequireRole } from './auth/RequireAuth';
import { Layout } from './components/Layout';
import { AdminPage } from './pages/AdminPage';
import { EventDetailPage } from './pages/EventDetailPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { RouteErrorPage } from './pages/RouteErrorPage';
import { VenueEventPage } from './pages/VenueEventPage';
import { VenuePage } from './pages/VenuePage';

export const router = createBrowserRouter([
  {
    Component: Layout,
    children: [
      {
        // Pathless so the boundary renders inside the layout and the header survives a crash.
        ErrorBoundary: RouteErrorPage,
        children: [
          { index: true, Component: HomePage },
          { path: 'events/:id', Component: EventDetailPage },
          { path: 'login', Component: LoginPage },
          { path: 'register', Component: RegisterPage },
          { path: 'forgot-password', Component: ForgotPasswordPage },
          { path: 'reset-password', Component: ResetPasswordPage },
          {
            Component: RequireAuth,
            children: [
              { path: 'reservations', Component: ReservationsPage },
              {
                element: <RequireRole roles={['ORGANIZER', 'ADMIN']} />,
                children: [
                  { path: 'venue', Component: VenuePage },
                  { path: 'venue/events/:id', Component: VenueEventPage },
                ],
              },
              {
                element: <RequireRole roles={['ADMIN']} />,
                children: [{ path: 'admin', Component: AdminPage }],
              },
            ],
          },
          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },
]);
```

## Shënime

- **Vendimet e pronarit (2026-10-24):** vetëm reset-i i fjalëkalimit, pa verifikim email-i dhe pa njoftime, sepse ende s'kanë arsye biznesi; Mailpit në zhvillim, ofruesi i vërtetë në Fazën 12; link-u vlen 30 minuta (`PASSWORD_RESET_TTL_MINUTES`); një reset i suksesshëm mbyll çdo sesion të llogarisë; një email për adresë në minutë; dërgimi me një punë BullMQ, jo me outbox dhe Kafka.
- **Rrjedha:** `POST /auth/password-reset` vetëm e fut adresën në radhë dhe kthen 202 për çdo adresë. Worker-i gjen llogarinë, fshin link-et e mëparshme, ruan hash-in SHA-256 të një token-i 32 bajtësh dhe e dërgon email-in pas commit-it. `POST /auth/password-reset/confirm` e konsumon token-in me një `UPDATE ... RETURNING` të kushtëzuar, vendos hash-in e ri dhe revokon çdo refresh token, të gjitha në një transaksion.
- **Pse radha mban vetëm adresën:** token-i i qartë ekziston vetëm në kujtesën e worker-it dhe në email. Outbox-i dhe Kafka i mbajnë mesazhet, dhe Redis-i i mban punët e dështuara 24 orë, prandaj token-i nuk hyn në asnjërin.
- **Pa numërim llogarish:** handler-i HTTP bën të njëjtën punë për çdo adresë, një `queue.add`, kështu që as përgjigjja as koha nuk dallojnë. Kërkimi i llogarisë ndodh te worker-i. Kur radha nuk përgjigjet brenda 1 s, përgjigjja është 503, e njëjtë për çdo adresë. Ndryshe nga Faza 6 (fail-open), këtu ende s'është bërë asgjë: një 503 i ndershëm është më mirë se një 202 që premton një email që s'do të vijë.
- **Token-i:** 32 bajte të rastësishme, SHA-256 në databazë (`opaque-token.ts`, tani i përbashkët me refresh token-at), vetëm link-u më i ri vlen, një përdorim i vetëm. `UPDATE`-i i kushtëzuar vendos nën bllokimin e rreshtit, si te Faza 4: një konfirmim i dytë ose i njëkohshëm nuk gjen asnjë rresht. Një `SELECT` para `UPDATE`-it do të ishte check-then-act, dhe testi i njëkohshmërisë e kap: e mban rreshtin të bllokuar derisa të pesë konfirmimet presin mbi të.
- **Link-u:** ndërtohet nga `FRONTEND_URL`, kurrë nga header-i `Host` i kërkesës; përndryshe një sulmues e drejton link-un e viktimës drejt domenit të vet (reset poisoning). Token-i është në fragment (`#token=`), që shfletuesi nuk e dërgon në server: nuk del në access log-e as në header-in `Referer`. Faqja e lexon një herë dhe e heq nga adresa.
- **nodemailer 10.1.7:** pa varësi, me tipet e veta. 10.1.0, versioni që kishte dy javë, ka tri këshilla mesatare sigurie në `addressparser` (GHSA-8c8m-p3m8-cjg8, GHSA-m943-m63m-w62w, GHSA-85x2-q946-cp5h), të rregulluara pas 10.1.3; `npm audit` për 10.1.7 jep 0. Afatet SMTP janë 10 s; parazgjedhjet janë 2 minuta për lidhjen, 30 s për përshëndetjen dhe 10 minuta për një socket të heshtur.
- **Mailpit v1.31.4:** amd64 dhe arm64, me healthcheck `/mailpit readyz` në imazh. Email-et nuk ruhen në volum, sepse në zhvillim janë të përkohshme. Faqja: http://localhost:8025.
- **Pastrimi:** puna orare `purge-expired-tokens` tani fshin edhe link-et e skaduara.
- **Provuar në kopjen e repos:** typecheck, typecheck:db, lint dhe build në backend dhe frontend; 48 teste unit; 300 e2e në 22 fajle (15 të reja); migrimi poshtë dhe lart dy herë. Secili test i ri u pa duke dështuar kundër kodit të prishur në mënyrën që ruan (12 prishje).
- **Frontend-i, me dorë në Chrome (2026-10-24):** nëpërmjet `playwright-core` jashtë projektit, kundër backend-it dhe Vite-s së kopjes, me email-in e vërtetë në Mailpit. 15 kontrolle kaluan: link-u te faqja e hyrjes, e njëjta fjali për një adresë të panjohur, token-i i hequr nga adresa, gabimi i fushës për një fjalëkalim të shkurtër, njoftimi pas reset-it, fjalëkalimi i vjetër i refuzuar dhe i riu që hyn, link-u i përdorur dhe faqja pa token me mesazhin e link-ut të vdekur, dhe një tab i hyrë që del jashtë pas reset-it. Asnjë gabim JavaScript.
- **Nuk provohet:** barazia e kohës nuk matet, vjen nga dizajni (i njëjti kod për çdo adresë); frontend-i nuk ka teste të automatizuara; `@StrictRateLimit()` mbi të dy rrugët provohet vetëm te `rate-limit` e2e, për login-in.
- **Për Fazën 12:** ofruesi i vërtetë kërkon kredenciale SMTP dhe TLS (`SMTP_USER`, `SMTP_PASSWORD`, `requireTLS`), një domen dërguesi të verifikuar (SPF, DKIM), dhe `FRONTEND_URL` bëhet domeni publik.
- **Ende e hapur:** rezultati i punës (`{ sent: false }`) tregon në Redis për 1 orë nëse një adresë ka llogari, dhe një punë e dështuar e mban adresën 24 orë; Redis-i është i brendshëm, por kjo duhet ditur. Token-i i aksesit mbetet i vlefshëm deri në 15 minuta pas reset-it, si te Faza 1.
- **Zbatimi pas miratimit:** `npm install nodemailer@10.1.7`; vlerat e reja në `.env`; `docker compose up -d mailpit`; fajlet si më sipër; `npm run db:up`; pastaj typecheck, lint dhe testet.
