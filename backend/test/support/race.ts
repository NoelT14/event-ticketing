import type { DataSource, EntityManager, QueryRunner } from 'typeorm';

export interface RaceOutcome<T> {
  fulfilled: T[];
  rejected: unknown[];
}

// Each attempt gets its own transaction, all in flight at once.
export async function race<T>(
  dataSource: DataSource,
  attempts: number,
  work: (manager: EntityManager, index: number) => Promise<T>,
): Promise<RaceOutcome<Awaited<T>>> {
  const settled = await Promise.allSettled(
    Array.from({ length: attempts }, (_unused, index) =>
      dataSource.transaction((manager) => work(manager, index)),
    ),
  );

  return {
    // Promise.allSettled unwraps, so the fulfilled type is Awaited<T>.
    fulfilled: settled
      .filter((result): result is PromiseFulfilledResult<Awaited<T>> => {
        return result.status === 'fulfilled';
      })
      .map((result) => result.value),
    rejected: settled
      .filter((result): result is PromiseRejectedResult => {
        return result.status === 'rejected';
      })
      .map((result) => result.reason),
  };
}

// Holds `count` transactions open at once so every read happens before any
// write. Deterministic, unlike hoping the scheduler interleaves. Needs one
// pooled connection each, so keep count well under DB_POOL_MAX.
export async function openTransactions(
  dataSource: DataSource,
  count: number,
): Promise<QueryRunner[]> {
  return Promise.all(
    Array.from({ length: count }, async () => {
      const runner = dataSource.createQueryRunner();

      await runner.connect();
      await runner.startTransaction();

      return runner;
    }),
  );
}

export async function closeTransactions(runners: QueryRunner[]): Promise<void> {
  for (const runner of runners) {
    if (runner.isTransactionActive) {
      await runner.rollbackTransaction();
    }

    await runner.release();
  }
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;

    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
