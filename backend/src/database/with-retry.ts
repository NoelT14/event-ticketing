import { Logger } from '@nestjs/common';

const RETRYABLE = new Set(['40001', '40P01']);

const logger = new Logger('withRetry');

function isRetryable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    RETRYABLE.has(error.code)
  );
}

export async function withRetry<T>(
  work: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) {
        throw error;
      }

      logger.warn(`Retrying after ${String(attempt)} attempt(s)`);

      // Jitter, so two victims do not collide again in lockstep.
      await new Promise((resolve) =>
        setTimeout(resolve, Math.random() * 20 * attempt),
      );
    }
  }
}
