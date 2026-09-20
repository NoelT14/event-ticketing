// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('reservations', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table
      .uuid('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT');

    table
      .uuid('ticket_type_id')
      .notNullable()
      .references('id')
      .inTable('ticket_types')
      .onDelete('RESTRICT');

    table.integer('quantity').notNullable();
    table.text('status').notNullable().defaultTo('PENDING');
    table.timestamp('expires_at', { useTz: true }).notNullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['user_id'], 'reservations_user_id_index');

    // Phase 6 expiry sweeps on exactly this pair.
    table.index(
      ['status', 'expires_at'],
      'reservations_status_expires_at_index',
    );
  });

  await knex.raw(`
    ALTER TABLE reservations
      ADD CONSTRAINT reservations_quantity_positive
      CHECK (quantity > 0)
  `);

  await knex.raw(`
    ALTER TABLE reservations
      ADD CONSTRAINT reservations_status_check
      CHECK (status IN ('PENDING', 'CONFIRMED', 'EXPIRED', 'CANCELLED'))
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE reservations DROP CONSTRAINT reservations_status_check',
  );
  await knex.raw(
    'ALTER TABLE reservations DROP CONSTRAINT reservations_quantity_positive',
  );

  await knex.schema.dropTable('reservations');
};
