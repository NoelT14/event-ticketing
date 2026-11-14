import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

const COOKIE = 'refresh_token=';

// Truncates the users table, which cascades to refresh_tokens.
describe('Refresh, rotation and logout (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  const credentials = {
    email: 'someone@example.com',
    password: 'a-long-enough-password',
  };

  // Read Set-Cookie by hand rather than using a supertest agent: the cookie is
  // Secure, and a cookie jar over plain http would drop it.
  function refreshCookie(response: request.Response): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : [raw];
    const cookie = list.find(
      (entry) => typeof entry === 'string' && entry.startsWith(COOKIE),
    );

    if (cookie === undefined) {
      throw new Error('no refresh cookie on response');
    }

    return cookie;
  }

  function cookieHeader(response: request.Response): string {
    return refreshCookie(response).split(';')[0];
  }

  async function login(): Promise<request.Response> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(credentials)
      .expect(201);

    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);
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

  it('sets a hardened refresh cookie on login', async () => {
    const cookie = refreshCookie(await login());

    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/api/v1/auth');
  });

  it('stores the refresh token hashed, never in plaintext', async () => {
    const header = cookieHeader(await login());
    const value = header.slice(COOKIE.length);

    const rows: { token_hash: string }[] = await dataSource.query(
      'SELECT token_hash FROM refresh_tokens',
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].token_hash).not.toContain(value);
  });

  it('exchanges the cookie for a new access token and a new cookie', async () => {
    const first = cookieHeader(await login());

    const refreshed = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', first)
      .expect(200);

    expect(typeof refreshed.body.accessToken).toBe('string');
    expect(refreshed.body.expiresIn).toBe(900);
    expect(cookieHeader(refreshed)).not.toBe(first);
  });

  it('the rotated-away token stops working', async () => {
    const first = cookieHeader(await login());

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', first)
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', first)
      .expect(401);
  });

  it('revokes the whole family when a consumed token is replayed', async () => {
    const first = cookieHeader(await login());

    const refreshed = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', first)
      .expect(200);

    const second = cookieHeader(refreshed);

    // Replaying the consumed token: two parties hold it.
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', first)
      .expect(401);

    // The currently valid token is now dead too, which only holds if the
    // revocation committed rather than rolling back with the rejection.
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', second)
      .expect(401);

    const rows: { count: string }[] = await dataSource.query(
      'SELECT count(*)::text AS count FROM refresh_tokens WHERE revoked_at IS NULL',
    );

    expect(rows[0].count).toBe('0');
  });

  it('rejects a refresh with no cookie', async () => {
    await request(app.getHttpServer()).post('/api/v1/auth/refresh').expect(401);
  });

  it('rejects a refresh with an unknown token', async () => {
    await login();

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${COOKIE}not-a-real-token`)
      .expect(401);
  });

  it('rejects a refresh token past its expiry, though it was never used', async () => {
    const response = await login();

    await dataSource.query(
      `UPDATE refresh_tokens SET expires_at = now() - interval '1 second'`,
    );

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader(response))
      .expect(401);
  });

  it('logs out, clears the cookie, and kills the family', async () => {
    const cookie = cookieHeader(await login());

    const loggedOut = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie)
      .expect(204);

    expect(refreshCookie(loggedOut)).toContain('Expires=Thu, 01 Jan 1970');

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .expect(401);
  });

  it('logout is idempotent without a cookie', async () => {
    await request(app.getHttpServer()).post('/api/v1/auth/logout').expect(204);
  });

  it('an access token issued before logout still works until it expires', async () => {
    const response = await login();
    const cookie = cookieHeader(response);
    const accessToken = response.body.accessToken;

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie)
      .expect(204);

    // Documents the accepted tradeoff: the access token is not revocable.
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
  });
});
