// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('outbox', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    // No foreign key on purpose: the event outlives the row it describes.
    table.text('aggregate_type').notNullable();
    table.uuid('aggregate_id').notNullable();

    table.text('event_type').notNullable();
    table.jsonb('payload').notNullable();

    // Insertion order, not clock order: a clock stepping back cannot reorder events.
    table.specificType('position', 'bigint GENERATED ALWAYS AS IDENTITY');

    table.timestamp('published_at', { useTz: true }).nullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table.text('last_error').nullable();
    table.timestamp('locked_until', { useTz: true }).nullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['aggregate_type', 'aggregate_id'], 'outbox_aggregate_index');
  });

  // Partial: the relay only reads unpublished rows, so this stays small while the table grows.
  await knex.raw(`
    CREATE INDEX outbox_unpublished_index
        ON outbox (position)
     WHERE published_at IS NULL
  `);

  await knex.raw(`
    ALTER TABLE outbox
      ADD CONSTRAINT outbox_attempts_non_negative
      CHECK (attempts >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE outbox DROP CONSTRAINT outbox_attempts_non_negative',
  );

  await knex.schema.dropTable('outbox');
};
