import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { appConfig } from './config/app.config.js';
import { authConfig } from './config/auth.config.js';
import { databaseConfig } from './config/database.config.js';
import { validateEnv } from './config/env.validation.js';
import { kafkaConfig } from './config/kafka.config.js';
import { mailConfig } from './config/mail.config.js';
import { redisConfig } from './config/redis.config.js';
import { DatabaseModule } from './database/database.module.js';
import { QueueModule } from './queue/queue.module.js';

// What both processes need: configuration, the database and the BullMQ root.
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
    DatabaseModule,
    QueueModule,
  ],
})
export class CoreModule {}
