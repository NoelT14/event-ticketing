import { resolve } from 'node:path';
import knex, { type Knex } from 'knex';
import { requiredEnv } from '../../src/config/required-env.js';

export interface PostgresAddress {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

// Knex as the db:* scripts drive it, without knexfile.cjs, which reads ../.env.
export function migrator(address: PostgresAddress): Knex {
  return knex({
    client: 'pg',
    connection: address,
    migrations: {
      directory: resolve('db/migrations'),
      loadExtensions: ['.cjs'],
    },
  });
}

// The run's Postgres container, as test/setup-env.ts published it.
export function testPostgres(database = requiredEnv('POSTGRES_DB')): PostgresAddress {
  return {
    host: requiredEnv('POSTGRES_HOST'),
    port: Number(requiredEnv('POSTGRES_PORT')),
    user: requiredEnv('POSTGRES_USER'),
    password: requiredEnv('POSTGRES_PASSWORD'),
    database,
  };
}
