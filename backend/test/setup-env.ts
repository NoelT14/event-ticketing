import { inject } from 'vitest';

// Before a suite imports AppModule, so @nestjs/config prefers these over ../.env.
Object.assign(process.env, inject('testEnv'));
