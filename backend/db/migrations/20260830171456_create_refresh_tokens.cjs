// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('refresh_tokens', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table
      .uuid('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');

    // SHA-256 hex of the opaque token. Unique, and also the lookup path.
    table.text('token_hash').notNullable();
    table.unique(['token_hash'], { indexName: 'refresh_tokens_token_hash_unique' });

    // Groups every token descended from one login, so a lineage dies together.
    table.uuid('family_id').notNullable();

    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.timestamp('revoked_at', { useTz: true }).nullable();
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index(['family_id'], 'refresh_tokens_family_id_index');
    table.index(['user_id'], 'refresh_tokens_user_id_index');
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.schema.dropTable('refresh_tokens');
};
