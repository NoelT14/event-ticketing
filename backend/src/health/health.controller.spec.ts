import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { REDIS } from '../redis/redis.module.js';
import { HealthController } from './health.controller.js';

// Stubs for the two dependencies the report covers; each test decides how they answer.
function dependencies() {
  return {
    dataSource: { query: vi.fn(() => Promise.resolve([{ '?column?': 1 }])) },
    redis: { ping: vi.fn(() => Promise.resolve('PONG')) },
  };
}

describe('HealthController', () => {
  let stubs: ReturnType<typeof dependencies>;
  let health: HealthController;

  beforeEach(async () => {
    stubs = dependencies();

    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: DataSource, useValue: stubs.dataSource },
        { provide: REDIS, useValue: stubs.redis },
      ],
    }).compile();

    Logger.overrideLogger(false);
    health = moduleRef.get(HealthController);
  });

  it('reports ok when both dependencies answer', async () => {
    await expect(health.check()).resolves.toMatchObject({
      status: 'ok',
      database: 'up',
      cache: 'up',
    });
  });

  it('stays serving, degraded, when only Redis is down', async () => {
    stubs.redis.ping.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(health.check()).resolves.toMatchObject({
      status: 'degraded',
      database: 'up',
      cache: 'down',
    });
  });

  it('answers 503 with the report when the database is down', async () => {
    stubs.dataSource.query.mockRejectedValue(new Error('ECONNREFUSED'));

    const error: unknown = await health.check().catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      status: 'error',
      database: 'down',
      cache: 'up',
    });
  });

  it('answers live without touching either dependency, even when both are down', () => {
    stubs.dataSource.query.mockRejectedValue(new Error('ECONNREFUSED'));
    stubs.redis.ping.mockRejectedValue(new Error('ECONNREFUSED'));

    expect(health.live()).toMatchObject({ status: 'ok' });
    expect(stubs.dataSource.query).not.toHaveBeenCalled();
    expect(stubs.redis.ping).not.toHaveBeenCalled();
  });
});
