import { Logger, type Type } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_PREFIX, configureApp } from './app.setup.js';
import { appConfig } from './config/app.config.js';

// Shared by main.ts and api.ts, so the API container boots exactly as development does.
export async function startHttpServer(rootModule: Type<unknown>): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(rootModule);
  const config = app.get<ConfigType<typeof appConfig>>(appConfig.KEY);

  configureApp(app);

  await app.listen(config.port);

  Logger.log(
    `API listening on http://localhost:${String(config.port)}${API_PREFIX}`,
    'Bootstrap',
  );
}
