import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

/**
 * WARNING: this suite truncates the `users` table. `.env` points at the local
 * development database, which holds nothing worth keeping. Do not point it at
 * anything you care about. Phase 9 removes the hazard by giving each run its
 * own throwaway database through Testcontainers.
 */
describe('POST /auth/register (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  const validBody = {
    email: 'someone@example.com',
    password: 'a-long-enough-password',
  };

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

  it('creates the account and returns only id, email and role', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(validBody)
      .expect(201);

    expect(response.body).toEqual({
      id: expect.any(String),
      email: 'someone@example.com',
      role: 'USER',
      organizationId: null,
      credits: expect.any(Number),
    });
    // Proves the database-side gen_random_uuid() default round-trips back
    // through TypeORM rather than arriving as undefined.
    expect(response.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('never returns the password or its hash', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(validBody)
      .expect(201);

    const serialised = JSON.stringify(response.body);

    expect(serialised).not.toContain(validBody.password);
    expect(serialised).not.toContain('argon2');
    expect(response.body).not.toHaveProperty('passwordHash');
  });

  it('stores an argon2id hash, never the plaintext', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(validBody)
      .expect(201);

    const rows: { password_hash: string }[] = await dataSource.query(
      'SELECT password_hash FROM users WHERE email = $1',
      [validBody.email],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].password_hash.startsWith('$argon2id$')).toBe(true);
    expect(rows[0].password_hash).not.toContain(validBody.password);
  });

  it('normalises the email before storing it', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ ...validBody, email: '  SomeOne@Example.COM  ' })
      .expect(201);

    expect(response.body.email).toBe('someone@example.com');
  });

  it('treats a differently-cased duplicate as a duplicate', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(validBody)
      .expect(201);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ ...validBody, email: 'SOMEONE@EXAMPLE.COM' })
      .expect(409);

    expect(response.body).toMatchObject({ statusCode: 409, error: 'Conflict' });
  });

  it('rejects a short password with field-level detail', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ ...validBody, password: 'short' })
      .expect(400);

    expect(response.body.details).toContainEqual(
      expect.objectContaining({ field: 'password' }),
    );
  });

  it('rejects a malformed email', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ ...validBody, email: 'not-an-email' })
      .expect(400);
  });

  it('rejects an attempt to set a field the DTO does not declare', async () => {
    // whitelist + forbidNonWhitelisted from Phase 0 doing the work: the
    // concrete defence against mass assignment.
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ ...validBody, role: 'ADMIN' })
      .expect(400);
  });
});
