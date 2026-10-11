import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { redisConfig } from '../src/config/redis.config.js';
import { REDIS } from '../src/redis/redis.module.js';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';

// The only suite that keeps the real limiter.
describe('Rate limiting (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let redis: Redis;

  let limit: number;
  let authLimit: number;

  beforeAll(async () => {
    app = await createTestApp({ rateLimit: true });
    dataSource = app.get(DataSource);
    redis = app.get(REDIS);

    const config = app.get<ReturnType<typeof redisConfig>>(redisConfig.KEY);
    limit = config.rateLimitMax;
    authLimit = config.rateLimitAuthMax;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE users CASCADE');
    await redis.flushdb();
  });

  it('allows requests up to the limit', async () => {
    for (let i = 0; i < limit; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
    }
  }, 60000);

  it('refuses the request past the limit with 429', async () => {
    for (let i = 0; i < limit; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
    }

    await request(app.getHttpServer()).get('/api/v1/events').expect(429);
  }, 60000);

  it('gives the auth routes a much tighter budget', async () => {
    for (let i = 0; i < authLimit; i += 1) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: `nobody${String(i)}@example.com`, password: PASSWORD })
        .expect(401);
    }

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: PASSWORD })
      .expect(429);
  }, 60000);

  it('reaches the auth limit well before the default one', () => {
    expect(authLimit).toBeLessThan(limit);
  });

  it('does not throttle the health probe', async () => {
    for (let i = 0; i < limit + 10; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    }
  }, 60000);

  // trust proxy is off until Phase 11, so a spoofed header must not reset the counter.
  it('ignores a forged X-Forwarded-For', async () => {
    for (let i = 0; i < limit; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
    }

    await request(app.getHttpServer())
      .get('/api/v1/events')
      .set('X-Forwarded-For', '203.0.113.42')
      .expect(429);
  }, 60000);

  it('allows requests when Redis is unreachable', async () => {
    const broken = await createTestApp({ rateLimit: true });
    const brokenRedis = broken.get<Redis>(REDIS);

    brokenRedis.disconnect();

    try {
      for (let i = 0; i < 10; i += 1) {
        await request(broken.getHttpServer()).get('/api/v1/events').expect(200);
      }
    } finally {
      await broken.close();
    }
  }, 60000);
});
