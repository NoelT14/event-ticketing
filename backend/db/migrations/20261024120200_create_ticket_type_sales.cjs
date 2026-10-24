// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('ticket_type_sales', (table) => {
    // No foreign key: a projection is derived data and must not block what it counts.
    table.uuid('ticket_type_id').primary();

    table.integer('tickets_sold').notNullable().defaultTo(0);
    table.integer('credits_earned').notNullable().defaultTo(0);

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
  });

  await knex.raw(`
    ALTER TABLE ticket_type_sales
      ADD CONSTRAINT ticket_type_sales_non_negative
      CHECK (tickets_sold >= 0 AND credits_earned >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE ticket_type_sales DROP CONSTRAINT ticket_type_sales_non_negative',
  );

  await knex.schema.dropTable('ticket_type_sales');
};
