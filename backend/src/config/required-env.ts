/**
 * Reads a variable that `validateEnv` has already proven present.
 *
 * The throw is unreachable in practice; it exists so the return type is
 * `string` rather than `string | undefined`, which keeps the config factories
 * free of casts.
 */
export function requiredEnv(name: string): string {
  const value = process.env[name];

  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}
