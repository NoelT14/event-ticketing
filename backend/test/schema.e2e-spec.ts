import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Knex } from 'knex';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';
import { migrator, testPostgres } from './support/database.js';
import { errorCode } from './support/race.js';

const MIGRATIONS = readdirSync(resolve('db/migrations')).filter((file) =>
  file.endsWith('.cjs'),
);

// What TypeORM would rewrite only because Knex owns it and entities never declare it.
const KNEX_OWNED: RegExp[] = [
  /^ALTER TABLE "\w+" DROP CONSTRAINT "\w+"$/,
  /^DROP INDEX "public"\."\w+"$/,
  /^ALTER TABLE "\w+" ADD CONSTRAINT "FK_\w+" FOREIGN KEY /,
  /^ALTER TABLE "\w+" ALTER COLUMN "(created_at|updated_at)" SET DEFAULT now\(\)$/,
];

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

interface Outcome {
  code?: string;
  constraint?: string;
}

interface ConstraintCase {
  constraint: string;
  code: string;
  sql: string;
}

class RolledBack {
  constructor(readonly outcome: Outcome) {}
}

function constraintOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'constraint' in error) {
    const constraint = (error as { constraint: unknown }).constraint;

    return typeof constraint === 'string' ? constraint : undefined;
  }

  return undefined;
}

// Everything our migrations define, in a form two snapshots can be compared by.
// Knex's own tables are left out: the first up() creates them, and no down() removes them.
async function schemaSnapshot(db: Knex): Promise<string[]> {
  const result = await db.raw<{ rows: { line: string }[] }>(`
    SELECT format('column %s.%s %s null=%s default=%s',
                  table_name, column_name, data_type, is_nullable, column_default) AS line
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name NOT LIKE 'knex\\_%'
    UNION ALL
    SELECT format('constraint %s %s', conname, pg_get_constraintdef(oid))
      FROM pg_constraint
     WHERE connamespace = 'public'::regnamespace
       AND conrelid::regclass::text NOT LIKE 'knex\\_%'
    UNION ALL
    SELECT format('index %s', indexdef)
      FROM pg_indexes
     WHERE schemaname = 'public' AND tablename NOT LIKE 'knex\\_%'
  `);

  return result.rows.map((row) => row.line).sort();
}

// Fixed ids, so each case below can name the row it breaks.
const id = {
  buyer: randomUUID(),
  organizer: randomUUID(),
  organization: randomUUID(),
  event: randomUUID(),
  ticketType: randomUUID(),
  reservation: randomUUID(),
  outbox: randomUUID(),
};
const missing = randomUUID();

const FIXTURES = `
  INSERT INTO organizations (id, name) VALUES ('${id.organization}', 'Venue');
  INSERT INTO users (id, email, password_hash, credits)
       VALUES ('${id.buyer}', 'buyer@example.com', 'hash', 100);
  INSERT INTO users (id, email, password_hash, role, organization_id)
       VALUES ('${id.organizer}', 'organizer@example.com', 'hash', 'ORGANIZER', '${id.organization}');
  INSERT INTO events (id, organization_id, name, starts_at, ends_at)
       VALUES ('${id.event}', '${id.organization}', 'Concert',
               now() + interval '1 day', now() + interval '2 days');
  INSERT INTO ticket_types (id, event_id, name, price_credits, quantity_total, quantity_available)
       VALUES ('${id.ticketType}', '${id.event}', 'General', 10, 5, 4);
  INSERT INTO reservations (id, user_id, ticket_type_id, quantity, expires_at)
       VALUES ('${id.reservation}', '${id.buyer}', '${id.ticketType}', 1, now() + interval '15 minutes');
  INSERT INTO payments (reservation_id, user_id, amount_credits)
       VALUES ('${id.reservation}', '${id.buyer}', 10);
  INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
       VALUES ('${id.buyer}', 'refresh-hash', '${randomUUID()}', now() + interval '7 days');
  INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ('${id.buyer}', 'reset-hash', now() + interval '30 minutes');
  INSERT INTO outbox (id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ('${id.outbox}', 'Reservation', '${id.reservation}', 'ReservationCreated', '{}');
  INSERT INTO ticket_type_sales (ticket_type_id) VALUES ('${id.ticketType}');
`;

function check(constraint: string, sql: string): ConstraintCase {
  return { constraint, code: CHECK_VIOLATION, sql };
}

function unique(constraint: string, sql: string): ConstraintCase {
  return { constraint, code: UNIQUE_VIOLATION, sql };
}

function foreignKey(constraint: string, sql: string): ConstraintCase {
  return { constraint, code: FOREIGN_KEY_VIOLATION, sql };
}

// One statement per constraint that only that constraint can refuse.
const CASES: ConstraintCase[] = [
  check('users_role_check', `UPDATE users SET role = 'WIZARD' WHERE id = '${id.buyer}'`),
  check(
    'users_organizer_has_organization',
    `UPDATE users SET role = 'ORGANIZER' WHERE id = '${id.buyer}'`,
  ),
  check('users_credits_non_negative', `UPDATE users SET credits = -1 WHERE id = '${id.buyer}'`),
  check('events_status_check', `UPDATE events SET status = 'CANCELLED'`),
  check('events_ends_after_starts', `UPDATE events SET ends_at = starts_at`),
  check('ticket_types_price_non_negative', `UPDATE ticket_types SET price_credits = -1`),
  check(
    'ticket_types_total_positive',
    `UPDATE ticket_types SET quantity_total = 0, quantity_available = 0`,
  ),
  check('ticket_types_available_within_total', `UPDATE ticket_types SET quantity_available = -1`),
  check('ticket_types_available_within_total', `UPDATE ticket_types SET quantity_available = 6`),
  check('reservations_quantity_positive', `UPDATE reservations SET quantity = 0`),
  check('reservations_status_check', `UPDATE reservations SET status = 'REFUNDED'`),
  check('payments_amount_positive', `UPDATE payments SET amount_credits = 0`),
  check('outbox_attempts_non_negative', `UPDATE outbox SET attempts = -1`),
  check('outbox_version_positive', `UPDATE outbox SET version = 0`),
  check('ticket_type_sales_non_negative', `UPDATE ticket_type_sales SET tickets_sold = -1`),
  check('ticket_type_sales_non_negative', `UPDATE ticket_type_sales SET credits_earned = -1`),

  unique(
    'users_email_unique',
    `INSERT INTO users (email, password_hash) VALUES ('buyer@example.com', 'hash')`,
  ),
  unique('organizations_name_unique', `INSERT INTO organizations (name) VALUES ('Venue')`),
  unique(
    'ticket_types_event_id_name_unique',
    `INSERT INTO ticket_types (event_id, name, price_credits, quantity_total, quantity_available)
          VALUES ('${id.event}', 'General', 10, 5, 5)`,
  ),
  unique(
    'payments_reservation_id_unique',
    `INSERT INTO payments (reservation_id, user_id, amount_credits)
          VALUES ('${id.reservation}', '${id.buyer}', 10)`,
  ),
  unique(
    'refresh_tokens_token_hash_unique',
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
          VALUES ('${id.buyer}', 'refresh-hash', '${randomUUID()}', now())`,
  ),
  unique(
    'password_reset_tokens_token_hash_unique',
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
          VALUES ('${id.buyer}', 'reset-hash', now())`,
  ),

  foreignKey(
    'users_organization_id_foreign',
    `UPDATE users SET organization_id = '${missing}' WHERE id = '${id.buyer}'`,
  ),
  foreignKey(
    'events_organization_id_foreign',
    `UPDATE events SET organization_id = '${missing}'`,
  ),
  foreignKey('ticket_types_event_id_foreign', `UPDATE ticket_types SET event_id = '${missing}'`),
  foreignKey('reservations_user_id_foreign', `UPDATE reservations SET user_id = '${missing}'`),
  foreignKey(
    'reservations_ticket_type_id_foreign',
    `UPDATE reservations SET ticket_type_id = '${missing}'`,
  ),
  foreignKey(
    'payments_reservation_id_foreign',
    `UPDATE payments SET reservation_id = '${missing}'`,
  ),
  foreignKey('payments_user_id_foreign', `UPDATE payments SET user_id = '${missing}'`),
  foreignKey('refresh_tokens_user_id_foreign', `UPDATE refresh_tokens SET user_id = '${missing}'`),
  foreignKey(
    'password_reset_tokens_user_id_foreign',
    `UPDATE password_reset_tokens SET user_id = '${missing}'`,
  ),
];

describe('Schema (e2e)', () => {
  // A database of its own: rolling every migration back must not disturb other suites.
  const database = `schema_${randomBytes(6).toString('hex')}`;
  let admin: Knex;
  let db: Knex;

  beforeAll(async () => {
    admin = migrator(testPostgres());
    await admin.raw(`CREATE DATABASE ${database}`);
    db = migrator(testPostgres(database));
  });

  afterAll(async () => {
    await db.destroy();
    await admin.raw(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.destroy();
  });

  // Runs in a transaction that is always rolled back, so a missing constraint cannot leak a row.
  async function attempt(sql: string): Promise<Outcome> {
    try {
      await db.transaction(async (trx) => {
        let outcome: Outcome = {};

        try {
          await trx.raw(sql);
        } catch (error: unknown) {
          outcome = { code: errorCode(error), constraint: constraintOf(error) };
        }

        throw new RolledBack(outcome);
      });
    } catch (error: unknown) {
      if (error instanceof RolledBack) {
        return error.outcome;
      }

      throw error;
    }

    throw new Error('The transaction was not rolled back');
  }

  describe('migrations', () => {
    it('each down() undoes exactly its up(), at every step of the history', async () => {
      for (const file of MIGRATIONS) {
        const before = await schemaSnapshot(db);

        await db.migrate.up();
        await db.migrate.down();
        expect(await schemaSnapshot(db), `down() of ${file}`).toEqual(before);

        await db.migrate.up();
      }

      const [completed, pending] = (await db.migrate.list()) as [
        unknown[],
        unknown[],
      ];

      expect(completed).toHaveLength(MIGRATIONS.length);
      expect(pending).toEqual([]);
    }, 60_000);

    it('rolls all the way back to Knex bookkeeping only, and up again', async () => {
      await db.migrate.rollback(undefined, true);

      const tables = await db.raw<{ rows: { table_name: string }[] }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
      );

      expect(tables.rows.map((row) => row.table_name).sort()).toEqual([
        'knex_migrations',
        'knex_migrations_lock',
      ]);

      await db.migrate.latest();
    });
  });

  describe('entities', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createTestApp();
    });

    afterAll(async () => {
      await app.close();
    });

    it('match the migrated schema: TypeORM wants nothing but what Knex owns', async () => {
      const pending = await app.get(DataSource).driver.createSchemaBuilder().log();
      const drift = pending.upQueries
        .map((query) => query.query)
        .filter((sql) => !KNEX_OWNED.some((owned) => owned.test(sql)));

      expect(drift).toEqual([]);
    });
  });

  describe('constraints', () => {
    beforeAll(async () => {
      await db.migrate.latest();
      await db.raw(FIXTURES);
    });

    it('every CHECK, UNIQUE and FOREIGN KEY in the schema has a case below', async () => {
      const result = await db.raw<{ rows: { conname: string }[] }>(`
        SELECT conname FROM pg_constraint
         WHERE connamespace = 'public'::regnamespace
           AND contype IN ('c', 'u', 'f')
      `);
      const inSchema = result.rows.map((row) => row.conname).sort();
      const covered = [...new Set(CASES.map((c) => c.constraint))].sort();

      expect(covered).toEqual(inSchema);
    });

    it.each(CASES.map((c) => [c.constraint, c] as const))(
      '%s refuses a write that breaks it',
      async (_name, { constraint, code, sql }) => {
        expect(await attempt(sql)).toEqual({ code, constraint });
      },
    );

    it('an organization that owns events cannot be deleted', async () => {
      const outcome = await attempt(
        `DELETE FROM organizations WHERE id = '${id.organization}'`,
      );

      expect(outcome.code).toBe(FOREIGN_KEY_VIOLATION);
    });

    it('deleting a user takes their refresh and reset tokens with it', async () => {
      const leaving = randomUUID();

      await db.raw(`
        INSERT INTO users (id, email, password_hash) VALUES ('${leaving}', 'leaving@example.com', 'hash');
        INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
             VALUES ('${leaving}', 'leaving-refresh', '${randomUUID()}', now());
        INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
             VALUES ('${leaving}', 'leaving-reset', now());
        DELETE FROM users WHERE id = '${leaving}';
      `);

      const left = await db.raw<{ rows: { count: string }[] }>(
        `SELECT (SELECT count(*) FROM refresh_tokens WHERE user_id = ?)
              + (SELECT count(*) FROM password_reset_tokens WHERE user_id = ?) AS count`,
        [leaving, leaving],
      );

      expect(left.rows[0]?.count).toBe('0');
    });

    it('a user with reservations or payments cannot be deleted', async () => {
      const outcome = await attempt(`DELETE FROM users WHERE id = '${id.buyer}'`);

      expect(outcome.code).toBe(FOREIGN_KEY_VIOLATION);
    });
  });
});
