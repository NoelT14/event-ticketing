// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('events', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    // RESTRICT: you cannot delete a venue that still has events on the books.
    table
      .uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');

    table.text('name').notNullable();
    table.text('description').nullable();

    table.timestamp('starts_at', { useTz: true }).notNullable();
    table.timestamp('ends_at', { useTz: true }).notNullable();

    table.text('status').notNullable().defaultTo('DRAFT');

    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    // One index per reader: the organizer's own list, and the public listing.
    table.index(['organization_id'], 'events_organization_id_index');
    table.index(['status', 'starts_at'], 'events_status_starts_at_index');
  });

  // Raw SQL: named constraints, and the rules read better written out.
  await knex.raw(`
    ALTER TABLE events
      ADD CONSTRAINT events_status_check
      CHECK (status IN ('DRAFT', 'PUBLISHED'))
  `);

  await knex.raw(`
    ALTER TABLE events
      ADD CONSTRAINT events_ends_after_starts
      CHECK (ends_at > starts_at)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('ALTER TABLE events DROP CONSTRAINT events_ends_after_starts');
  await knex.raw('ALTER TABLE events DROP CONSTRAINT events_status_check');

  await knex.schema.dropTable('events');
};
