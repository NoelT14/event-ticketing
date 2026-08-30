import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

type DependencyState = 'up' | 'down';

interface HealthReport {
  status: 'ok' | 'error';
  database: DependencyState;
  uptimeSeconds: number;
}

/**
 * Hand-written rather than `@nestjs/terminus`, which earns its place once there
 * are several dependencies to report on and containers need a liveness versus
 * readiness split. Today there is exactly one dependency.
 */
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  @Get()
  async check(): Promise<HealthReport> {
    const database = await this.pingDatabase();

    const report: HealthReport = {
      status: database === 'up' ? 'ok' : 'error',
      database,
      uptimeSeconds: Math.floor(process.uptime()),
    };

    // A health endpoint that answers 200 while a dependency is down is worse
    // than no health endpoint: every probe built on it reports healthy.
    if (database === 'down') {
      throw new ServiceUnavailableException(report);
    }

    return report;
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
}
