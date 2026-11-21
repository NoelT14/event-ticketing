import 'reflect-metadata';
import { ApiModule } from './api.module.js';
import { startHttpServer } from './http-server.js';

// The API container: HTTP only.
await startHttpServer(ApiModule);
