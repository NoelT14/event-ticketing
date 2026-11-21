import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

// The worker container: no HTTP server. Open queue and Kafka connections keep the process alive.
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();

Logger.log('Worker started', 'Bootstrap');
