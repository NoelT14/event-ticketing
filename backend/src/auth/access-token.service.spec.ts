import { JwtService } from '@nestjs/jwt';
import { AccessTokenService } from './access-token.service.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';

function buildService(secret = SECRET): {
  service: AccessTokenService;
  jwtService: JwtService;
} {
  const jwtService = new JwtService({
    secret,
    signOptions: { algorithm: 'HS256', expiresIn: 900 },
    verifyOptions: { algorithms: ['HS256'] },
  });

  const service = new AccessTokenService(jwtService, {
    jwtSecret: secret,
    accessTtlSeconds: 900,
    refreshTtlDays: 7,
    passwordResetTtlMinutes: 30,
  });

  return { service, jwtService };
}

function encodeSegment(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('AccessTokenService', () => {
  it('issues a token whose subject is the user id', async () => {
    const { service } = buildService();

    const issued = await service.issue('user-1');
    const payload = await service.verify(issued.accessToken);

    expect(payload.sub).toBe('user-1');
    expect(issued.expiresIn).toBe(900);
  });

  it('rejects a token signed with a different secret', async () => {
    const { service } = buildService();
    const other = buildService('a-completely-different-secret-32-chars');

    const issued = await other.service.issue('user-1');

    await expect(service.verify(issued.accessToken)).rejects.toThrow();
  });

  it('rejects a tampered payload', async () => {
    const { service } = buildService();
    const issued = await service.issue('user-1');

    const [header, , signature] = issued.accessToken.split('.');
    const forged = encodeSegment({ sub: 'someone-else' });

    await expect(
      service.verify(`${header}.${forged}.${signature}`),
    ).rejects.toThrow();
  });

  // Fails if `algorithms` is ever removed from verifyOptions.
  it('rejects an unsigned token claiming alg: none', async () => {
    const { service } = buildService();

    const header = encodeSegment({ alg: 'none', typ: 'JWT' });
    const payload = encodeSegment({ sub: 'attacker' });

    await expect(service.verify(`${header}.${payload}.`)).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const { service, jwtService } = buildService();

    const expired = await jwtService.signAsync(
      { sub: 'user-1' },
      { expiresIn: -10 },
    );

    await expect(service.verify(expired)).rejects.toThrow();
  });

  it('rejects a validly signed token with no subject', async () => {
    const { service, jwtService } = buildService();

    const noSubject = await jwtService.signAsync({ role: 'ADMIN' });

    await expect(service.verify(noSubject)).rejects.toThrow();
  });
});
