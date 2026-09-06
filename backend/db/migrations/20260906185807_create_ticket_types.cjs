// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('ticket_types', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    // RESTRICT: an event that still has tiers cannot be deleted.
    table
      .uuid('event_id')
      .notNullable()
      .references('id')
      .inTable('events')
      .onDelete('RESTRICT');

    table.text('name').notNullable();
    // Scoped to the event: two concerts may each have a "VIP".
    table.unique(['event_id', 'name'], {
      indexName: 'ticket_types_event_id_name_unique',
    });

    table.integer('price_credits').notNullable();
    table.integer('quantity_total').notNullable();
    table.integer('quantity_available').notNullable();

    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index(['event_id'], 'ticket_types_event_id_index');
  });

  await knex.raw(`
    ALTER TABLE ticket_types
      ADD CONSTRAINT ticket_types_price_non_negative
      CHECK (price_credits >= 0)
  `);

  await knex.raw(`
    ALTER TABLE ticket_types
      ADD CONSTRAINT ticket_types_total_positive
      CHECK (quantity_total > 0)
  `);

  // The two rules the whole project exists to keep: never sell more than you
  // have, and never hand back more than existed.
  await knex.raw(`
    ALTER TABLE ticket_types
      ADD CONSTRAINT ticket_types_available_within_total
      CHECK (quantity_available >= 0 AND quantity_available <= quantity_total)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_available_within_total',
  );
  await knex.raw(
    'ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_total_positive',
  );
  await knex.raw(
    'ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_price_non_negative',
  );

  await knex.schema.dropTable('ticket_types');
};
