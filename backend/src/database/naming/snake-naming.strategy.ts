import { DefaultNamingStrategy, type NamingStrategyInterface } from 'typeorm';

export function snakeCase(input: string): string {
  return input
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/**
 * Maps camelCase entity properties onto snake_case Postgres columns.
 *
 * Written by hand rather than pulled from `typeorm-naming-strategies`, whose
 * peer range is TypeORM 0.2/0.3 and does not support the 1.x line we run on.
 *
 * Only the column-name methods are overridden. Constraint and index naming is
 * deliberately left alone: Knex migrations own the schema, so TypeORM never
 * generates a constraint name for us.
 *
 * Table names are NOT derived here. Every entity declares its own table
 * explicitly, e.g. `@Entity('ticket_types')`. Automatic pluralisation breaks on
 * irregular nouns, and an explicit name keeps the entity readable next to the
 * migration that created the table.
 */
export class SnakeNamingStrategy
  extends DefaultNamingStrategy
  implements NamingStrategyInterface
{
  override columnName(
    propertyName: string,
    customName: string,
    embeddedPrefixes: string[],
  ): string {
    const base = customName || snakeCase(propertyName);

    if (embeddedPrefixes.length === 0) {
      return base;
    }

    return `${snakeCase(embeddedPrefixes.join('_'))}_${base}`;
  }

  override joinColumnName(
    relationName: string,
    referencedColumnName: string,
  ): string {
    return snakeCase(`${relationName}_${referencedColumnName}`);
  }

  override joinTableColumnName(
    tableName: string,
    propertyName: string,
    columnName?: string,
  ): string {
    return snakeCase(`${tableName}_${columnName ?? propertyName}`);
  }
}
