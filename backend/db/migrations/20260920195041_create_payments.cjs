// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('payments', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    // UNIQUE is what makes charging twice for one reservation impossible.
    table
      .uuid('reservation_id')
      .notNullable()
      .unique({ indexName: 'payments_reservation_id_unique' })
      .references('id')
      .inTable('reservations')
      .onDelete('RESTRICT');

    table
      .uuid('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT');

    table.integer('amount_credits').notNullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['user_id'], 'payments_user_id_index');
  });

  await knex.raw(`
    ALTER TABLE payments
      ADD CONSTRAINT payments_amount_positive
      CHECK (amount_credits > 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE payments DROP CONSTRAINT payments_amount_positive',
  );

  await knex.schema.dropTable('payments');
};
