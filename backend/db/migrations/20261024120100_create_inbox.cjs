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
