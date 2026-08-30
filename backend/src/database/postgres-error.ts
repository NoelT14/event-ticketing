import { QueryFailedError } from 'typeorm';

const UNIQUE_VIOLATION = '23505';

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

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }

  const driverError: unknown = error.driverError;

  return (
    isPostgresDriverError(driverError) &&
    driverError.code === UNIQUE_VIOLATION &&
    driverError.constraint === constraint
  );
}
