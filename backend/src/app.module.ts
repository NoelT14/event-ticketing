import { Module } from '@nestjs/common';
import { ApiModule } from './api.module.js';
import { WorkerModule } from './worker.module.js';

// Both halves in one process for start:dev and the tests; containers run api.ts and worker.ts.
@Module({
  imports: [ApiModule, WorkerModule],
})
export class AppModule {}
