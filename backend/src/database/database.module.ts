import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import { databaseConfig } from '../config/database.config.js';
import { SnakeNamingStrategy } from './naming/snake-naming.strategy.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule.forFeature(databaseConfig)],
      inject: [databaseConfig.KEY],
      useFactory: (
        db: ConfigType<typeof databaseConfig>,
      ): TypeOrmModuleOptions => ({
        type: 'postgres',
        host: db.host,
        port: db.port,
        username: db.username,
        password: db.password,
        database: db.database,

        // Identifies our connections in pg_stat_activity, which is how you find
        // out who is holding a lock when Phase 4 goes wrong.
        applicationName: 'event-ticketing-api',

        // NEVER true. Knex migrations are the only thing allowed to change the
        // schema. `synchronize: true` alters the database at boot to match the
        // entities, silently fighting the migrations and dropping columns.
        synchronize: false,

        // Entities are registered per module with TypeOrmModule.forFeature.
        // Glob paths are the classic Nest trap: `src/**/*.entity.ts` works in
        // dev, `dist/**/*.entity.js` in production, and the mistake only shows
        // up after a build.
        autoLoadEntities: true,

        namingStrategy: new SnakeNamingStrategy(),

        // Connection count is a Phase 4 lever. Stated explicitly so it is
        // visible and tunable rather than an inherited driver default.
        poolSize: db.poolMax,

        logging: db.logging ? ['query', 'error', 'warn'] : ['error', 'warn'],

        // Already the TypeORM 1.x default, pinned so the security property is
        // visible in code. Under TypeORM 0.3 an `undefined` in a where clause
        // was silently dropped, so `findOne({ where: { id: undefined } })`
        // returned the first row in the table: a ready-made IDOR.
        invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
      }),
    }),
  ],
})
export class DatabaseModule {}
