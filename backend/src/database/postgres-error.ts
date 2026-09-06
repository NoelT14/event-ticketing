import { QueryFailedError } from 'typeorm';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

interface PostgresDriverError {
  code: string;
  constraint?: string;
}

function isPostgresDriverError(value: unknown): value is PostgresDriverError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { code?: unknown };

  return typeof candidate.code === 'string';
}

function violates(
  error: unknown,
  sqlState: string,
  constraint: string,
): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }

  const driverError: unknown = error.driverError;

  return (
    isPostgresDriverError(driverError) &&
    driverError.code === sqlState &&
    driverError.constraint === constraint
  );
}

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  return violates(error, UNIQUE_VIOLATION, constraint);
}

export function isForeignKeyViolation(
  error: unknown,
  constraint: string,
): boolean {
  return violates(error, FOREIGN_KEY_VIOLATION, constraint);
}
