// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  // DEFAULT 0 is what lets this run against existing rows with no backfill.
  await knex.schema.alterTable('users', (table) => {
    table.integer('credits').notNullable().defaultTo(0);
  });

  await knex.raw(`
    ALTER TABLE users
      ADD CONSTRAINT users_credits_non_negative
      CHECK (credits >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE users DROP CONSTRAINT users_credits_non_negative',
  );

  // Destructive: every balance goes with the column.
  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('credits');
  });
};
