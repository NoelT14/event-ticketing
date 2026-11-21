import 'reflect-metadata';
import { AppModule } from './app.module.js';
import { startHttpServer } from './http-server.js';

// API and worker in one process, for start:dev and the browser tests.
await startHttpServer(AppModule);
