import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

// Truncates the users table. See the warning in auth-register.e2e-spec.ts.
describe('Login and access tokens (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  const credentials = {
    email: 'someone@example.com',
    password: 'a-long-enough-password',
  };

  function encodeSegment(value: object): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
  }

  async function register(): Promise<void> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(credentials)
      .expect(201);
  }

  async function registerAndLogin(): Promise<string> {
    await register();

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);

    return response.body.accessToken;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE users CASCADE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns an access token and its lifetime', async () => {
    await register();

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);

    expect(typeof response.body.accessToken).toBe('string');
    expect(response.body.accessToken.split('.')).toHaveLength(3);
    expect(response.body.expiresIn).toBe(900);
  });

  it('never returns the password hash from login', async () => {
    await register();

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain('argon2');
  });

  it('answers identically for a wrong password and an unknown account', async () => {
    await register();

    const wrongPassword = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ ...credentials, password: 'a-different-password' })
      .expect(401);

    const unknownAccount = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: credentials.password })
      .expect(401);

    expect(wrongPassword.body.message).toBe(unknownAccount.body.message);
    expect(wrongPassword.body.error).toBe(unknownAccount.body.error);
  });

  it('rejects an unauthenticated request to a protected route', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
  });

  it('rejects an Authorization header without the Bearer scheme', async () => {
    const token = await registerAndLogin();

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', token)
      .expect(401);
  });

  it('returns the caller identified by the token', async () => {
    const token = await registerAndLogin();

    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.body).toEqual({
      id: expect.any(String),
      email: credentials.email,
    });
  });

  it('rejects a tampered token', async () => {
    const token = await registerAndLogin();

    const [header, , signature] = token.split('.');
    const forged = encodeSegment({ sub: 'someone-else' });

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${header}.${forged}.${signature}`)
      .expect(401);
  });

  it('rejects an unsigned alg: none token', async () => {
    await registerAndLogin();

    const header = encodeSegment({ alg: 'none', typ: 'JWT' });
    const payload = encodeSegment({ sub: 'attacker' });

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${header}.${payload}.`)
      .expect(401);
  });
});
