// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('organizations', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table.text('name').notNullable();
    table.unique(['name'], { indexName: 'organizations_name_unique' });

    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.alterTable('users', (table) => {
    table
      .uuid('organization_id')
      .nullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');

    table.index(['organization_id'], 'users_organization_id_index');
  });

  // Raw SQL: the business rule reads better written out, and the constraint
  // needs a name we choose so it can be recognised.
  await knex.raw(`
    ALTER TABLE users
      ADD CONSTRAINT users_organizer_has_organization
      CHECK (role <> 'ORGANIZER' OR organization_id IS NOT NULL)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE users DROP CONSTRAINT users_organizer_has_organization',
  );

  await knex.schema.alterTable('users', (table) => {
    table.dropIndex(['organization_id'], 'users_organization_id_index');
    table.dropColumn('organization_id');
  });

  await knex.schema.dropTable('organizations');
};
