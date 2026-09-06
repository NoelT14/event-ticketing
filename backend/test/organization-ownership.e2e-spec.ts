import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

// Truncates users and organizations.
describe('Organization ownership, IDOR and BOLA (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let adminToken: string;
  let organizerToken: string;
  let userToken: string;
  let organizationA: string;
  let organizationB: string;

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

  async function idOf(token: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    return response.body.id;
  }

  async function nameInDatabase(id: string): Promise<string> {
    const rows: { name: string }[] = await dataSource.query(
      'SELECT name FROM organizations WHERE id = $1',
      [id],
    );

    return rows[0].name;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE users, organizations CASCADE');

    adminToken = await registerAndLogin('admin@example.com', 'ADMIN');

    const createA = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Alpha' })
      .expect(201);
    organizationA = createA.body.id;

    const createB = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Beta' })
      .expect(201);
    organizationB = createB.body.id;

    organizerToken = await registerAndLogin('organizer@example.com');

    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organizationA}/organizers`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: await idOf(organizerToken) })
      .expect(204);

    userToken = await registerAndLogin('nobody@example.com');
  });

  describe('GET /organizations/:id', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${organizationA}`)
        .expect(401);
    });

    // 403 is function level: wrong kind of account, decided before any data.
    it('refuses a plain USER with 403', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${organizationA}`)
        .set('Authorization', `Bearer ${userToken}`)
        .expect(403);
    });

    it('lets an ADMIN read any organization', async () => {
      for (const id of [organizationA, organizationB]) {
        const response = await request(app.getHttpServer())
          .get(`/api/v1/organizations/${id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200);

        expect(response.body.id).toBe(id);
      }
    });

    it('lets an ORGANIZER read their own organization', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${organizationA}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(200);

      expect(response.body).toEqual({ id: organizationA, name: 'Alpha' });
    });

    // The BOLA case: a valid role, a real object, the wrong tenant.
    it('gives an ORGANIZER 404 for another organization', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${organizationB}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(404);
    });

    it('answers identically for "not yours" and "does not exist"', async () => {
      const notMine = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${organizationB}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(404);

      const missing = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${UNKNOWN_ID}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(404);

      // Any difference here tells an attacker which organizations exist.
      expect(notMine.body.message).toBe(missing.body.message);
      expect(notMine.body.error).toBe(missing.body.error);
      expect(notMine.body.statusCode).toBe(missing.body.statusCode);
    });

    it('returns 400 for a malformed id, not 500', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/organizations/not-a-uuid')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
    });
  });

  describe('PATCH /organizations/:id', () => {
    it('lets an ORGANIZER rename their own organization', async () => {
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${organizationA}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Alpha Renamed' })
        .expect(200);

      expect(response.body).toEqual({
        id: organizationA,
        name: 'Alpha Renamed',
      });
      await expect(nameInDatabase(organizationA)).resolves.toBe(
        'Alpha Renamed',
      );
    });

    // The test that matters: the row must be untouched, not just the response.
    it('refuses a cross-organization rename and writes nothing', async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${organizationB}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Hijacked' })
        .expect(404);

      await expect(nameInDatabase(organizationB)).resolves.toBe('Beta');
    });

    it('refuses a plain USER with 403', async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${organizationA}`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ name: 'Hijacked' })
        .expect(403);

      await expect(nameInDatabase(organizationA)).resolves.toBe('Alpha');
    });

    it('rejects a name another organization already holds', async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${organizationA}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Beta' })
        .expect(409);
    });

    // Client-provided ownership manipulation: the DTO declares only `name`.
    it.each(['organizationId', 'id'])(
      'rejects a body carrying %s',
      async (field) => {
        await request(app.getHttpServer())
          .patch(`/api/v1/organizations/${organizationA}`)
          .set('Authorization', `Bearer ${organizerToken}`)
          .send({ name: 'Alpha Renamed', [field]: organizationB })
          .expect(400);

        await expect(nameInDatabase(organizationA)).resolves.toBe('Alpha');
      },
    );
  });
});
