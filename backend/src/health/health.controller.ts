import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SkipThrottle } from '@nestjs/throttler';
import { REDIS } from '../redis/redis.module.js';
import type { Redis } from 'ioredis';


type DependencyState = 'up' | 'down';

interface HealthReport {
  status: 'ok' | 'degraded' | 'error';
  database: DependencyState;
  cache: DependencyState;
  uptimeSeconds: number;
}

/**
 * Hand-written rather than `@nestjs/terminus`, which earns its place once there
 * are several dependencies to report on and containers need a liveness versus
 * readiness split. Today there is exactly one dependency.
 */
@SkipThrottle()
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(REDIS)
    private readonly redis: Redis,
  ) { }

  @Get()
  async check(): Promise<HealthReport> {
    const [database, cache] = await Promise.all([
      this.pingDatabase(),
      this.pingCache(),
    ]);

    const report: HealthReport = {
      status: this.statusFrom(database, cache),
      database,
      cache,
      uptimeSeconds: Math.floor(process.uptime()),
    };

    // Postgres down is an outage; Redis down is slower, not broken. Reporting
    // 503 for a cache miss would take the whole site out of a load balancer
    // over something the application already survives.
    if (database === 'down') {
      throw new ServiceUnavailableException(report);
    }

    return report;
  }

  private statusFrom(
    database: DependencyState,
    cache: DependencyState,
  ): HealthReport['status'] {
    if (database === 'down') {
      return 'error';
    }

    return cache === 'down' ? 'degraded' : 'ok';
  }

  private async pingDatabase(): Promise<DependencyState> {
    try {
      // Raw SQL, deliberately: the canonical liveness probe. There is no schema
      // to query, and the point is to prove the pool can round-trip a query.
      await this.dataSource.query('SELECT 1');
      return 'up';
    } catch (error) {
      this.logger.error(
        'Database health check failed',
        error instanceof Error ? error.stack : String(error),
      );
      return 'down';
    }


  }

  private async pingCache(): Promise<DependencyState> {
    try {
      return (await this.redis.ping()) === 'PONG' ? 'up' : 'down';
    } catch (error) {
      this.logger.error(
        'Redis health check failed',
        error instanceof Error ? error.stack : String(error),
      );
      return 'down';
    }
  }
}
