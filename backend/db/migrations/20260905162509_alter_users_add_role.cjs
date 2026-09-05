// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.alterTable('users', (table) => {
    table.text('role').notNullable().defaultTo('USER');
  });

  // Raw SQL: a named CHECK constraint is awkward through the builder's
  // bindings signature, and the allowed set reads better written out.
  await knex.raw(`
    ALTER TABLE users
      ADD CONSTRAINT users_role_check
      CHECK (role IN ('USER', 'ORGANIZER', 'ADMIN'))
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('ALTER TABLE users DROP CONSTRAINT users_role_check');

  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('role');
  });
};
