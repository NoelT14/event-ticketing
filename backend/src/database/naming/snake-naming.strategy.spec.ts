import { SnakeNamingStrategy, snakeCase } from './snake-naming.strategy.js';

describe('snakeCase', () => {
  it.each([
    ['id', 'id'],
    ['createdAt', 'created_at'],
    ['ticketTypeId', 'ticket_type_id'],
    ['organizationId', 'organization_id'],
    // Consecutive capitals must not become one underscore per letter.
    ['HTTPServer', 'http_server'],
    ['reservedUntilUTC', 'reserved_until_utc'],
  ])('converts %s to %s', (input, expected) => {
    expect(snakeCase(input)).toBe(expected);
  });
});

describe('SnakeNamingStrategy', () => {
  const strategy = new SnakeNamingStrategy();

  describe('columnName', () => {
    it('snake-cases a camelCase property', () => {
      expect(strategy.columnName('createdAt', '', [])).toBe('created_at');
    });

    it('respects an explicitly configured column name over the derived one', () => {
      expect(strategy.columnName('createdAt', 'made_on', [])).toBe('made_on');
    });

    it('prefixes embedded columns', () => {
      expect(strategy.columnName('city', '', ['billingAddress'])).toBe(
        'billing_address_city',
      );
    });
  });

  describe('joinColumnName', () => {
    it('builds the foreign key column from the relation and referenced column', () => {
      expect(strategy.joinColumnName('organization', 'id')).toBe(
        'organization_id',
      );
    });

    it('snake-cases a camelCase relation name', () => {
      expect(strategy.joinColumnName('ticketType', 'id')).toBe(
        'ticket_type_id',
      );
    });
  });

  describe('joinTableColumnName', () => {
    it('falls back to the property name when no column is given', () => {
      expect(strategy.joinTableColumnName('event', 'id')).toBe('event_id');
    });

    it('prefers the explicit column name', () => {
      expect(strategy.joinTableColumnName('event', 'ignored', 'id')).toBe(
        'event_id',
      );
    });
  });
});
