import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

// Truncates users and organizations.
describe('Organizations and RBAC (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  const PASSWORD = 'a-long-enough-password';

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<string> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    return response.body.accessToken;
  }

  async function createOrganization(
    adminToken: string,
    name: string,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name })
      .expect(201);

    return response.body.id;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE users, organizations CASCADE');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /organizations', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .send({ name: 'Acme' })
        .expect(401);
    });

    it('refuses a plain USER with 403, not 401', async () => {
      const token = await registerAndLogin('user@example.com');

      const response = await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Acme' })
        .expect(403);

      expect(response.body).toMatchObject({ statusCode: 403 });
    });

    it('lets an ADMIN create one, returning an id to use next', async () => {
      const token = await registerAndLogin('admin@example.com', 'ADMIN');

      const response = await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Acme' })
        .expect(201);

      expect(response.body).toEqual({
        id: expect.any(String),
        name: 'Acme',
      });
    });

    it('rejects a duplicate name with 409', async () => {
      const token = await registerAndLogin('admin@example.com', 'ADMIN');
      await createOrganization(token, 'Acme');

      await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Acme' })
        .expect(409);
    });

    it('rejects a whitespace-only name with 400', async () => {
      const token = await registerAndLogin('admin@example.com', 'ADMIN');

      await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: '   ' })
        .expect(400);
    });
  });

  describe('POST /organizations/:id/organizers', () => {
    it('promotes the target and attaches them to the organization', async () => {
      const adminToken = await registerAndLogin('admin@example.com', 'ADMIN');
      const organizationId = await createOrganization(adminToken, 'Acme');

      const memberToken = await registerAndLogin('member@example.com');

      const before = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${memberToken}`)
        .expect(200);

      expect(before.body).toMatchObject({
        role: 'USER',
        organizationId: null,
      });

      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationId}/organizers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ userId: before.body.id })
        .expect(204);

      // Same token as before the promotion: the role is read per request.
      const after = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${memberToken}`)
        .expect(200);

      expect(after.body).toMatchObject({
        role: 'ORGANIZER',
        organizationId,
      });
    });

    it('returns 404 for an unknown organization', async () => {
      const adminToken = await registerAndLogin('admin@example.com', 'ADMIN');
      const memberToken = await registerAndLogin('member@example.com');

      const me = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${memberToken}`)
        .expect(200);

      await request(app.getHttpServer())
        .post(
          '/api/v1/organizations/11111111-1111-4111-8111-111111111111/organizers',
        )
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ userId: me.body.id })
        .expect(404);
    });

    it('returns 404 for an unknown user', async () => {
      const adminToken = await registerAndLogin('admin@example.com', 'ADMIN');
      const organizationId = await createOrganization(adminToken, 'Acme');

      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationId}/organizers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ userId: '22222222-2222-4222-8222-222222222222' })
        .expect(404);
    });

    it('returns 400 for a malformed organization id, not 500', async () => {
      const adminToken = await registerAndLogin('admin@example.com', 'ADMIN');

      await request(app.getHttpServer())
        .post('/api/v1/organizations/not-a-uuid/organizers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ userId: '22222222-2222-4222-8222-222222222222' })
        .expect(400);
    });

    it('refuses a plain USER with 403', async () => {
      const adminToken = await registerAndLogin('admin@example.com', 'ADMIN');
      const organizationId = await createOrganization(adminToken, 'Acme');
      const memberToken = await registerAndLogin('member@example.com');

      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationId}/organizers`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ userId: '22222222-2222-4222-8222-222222222222' })
        .expect(403);
    });

    it('refuses to silently demote another ADMIN', async () => {
      const adminToken = await registerAndLogin('admin@example.com', 'ADMIN');
      const organizationId = await createOrganization(adminToken, 'Acme');
      const otherToken = await registerAndLogin('other@example.com', 'ADMIN');

      const other = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${otherToken}`)
        .expect(200);

      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationId}/organizers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ userId: other.body.id })
        .expect(409);
    });
  });

  it('lets the database refuse an ORGANIZER with no organization', async () => {
    await registerAndLogin('member@example.com');

    // Bypasses the API entirely: this is users_organizer_has_organization,
    // not application validation.
    await expect(
      dataSource.query(`UPDATE users SET role = 'ORGANIZER' WHERE email = $1`, [
        'member@example.com',
      ]),
    ).rejects.toThrow();
  });
});
