// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  // Every row written before this migration has the v1 shape.
  await knex.schema.alterTable('outbox', (table) => {
    table.integer('version').notNullable().defaultTo(1);
  });

  await knex.raw(`
    ALTER TABLE outbox
      ADD CONSTRAINT outbox_version_positive
      CHECK (version >= 1)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('ALTER TABLE outbox DROP CONSTRAINT outbox_version_positive');

  await knex.schema.alterTable('outbox', (table) => {
    table.dropColumn('version');
  });
};
