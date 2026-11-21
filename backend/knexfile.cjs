// @ts-check
'use strict';

/**
 * Knex is a CLI-only migration tool here. It is never imported by the NestJS
 * application, so it does not share the app's module system.
 *
 * This file and the migrations are `.cjs` on purpose: `backend/package.json`
 * declares `"type": "module"`, which would make a plain `.js` file ESM, and the
 * Knex CLI loads its config and migrations with `require()`. A `.cjs` extension
 * is always CommonJS regardless of the package type, so the CLI works with no
 * flags, no loader and no transpiler.
 */

const fs = require('node:fs');
const path = require('node:path');

// The root .env Compose reads; absent in a container, which gets its variables injected.
const envFile = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

/** @type {import('knex').Knex.Config} */
const config = {
  client: 'pg',
  connection: {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DB,
  },
  migrations: {
    directory: path.resolve(__dirname, 'db', 'migrations'),
    extension: 'cjs',
    loadExtensions: ['.cjs'],
  },
};

module.exports = config;
