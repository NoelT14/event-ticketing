import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { authConfig } from '../config/auth.config.js';
import { AccessTokenService } from './access-token.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';

function contextFor(authorization?: string): {
  context: ExecutionContext;
  request: Partial<AuthenticatedRequest>;
} {
  const request: Partial<AuthenticatedRequest> = {
    headers: authorization === undefined ? {} : { authorization },
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;

  return { context, request };
}

// No fakes: JwtService is pure computation, and faking it would test nothing.
describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let tokens: AccessTokenService;
  let jwt: JwtService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: SECRET,
          signOptions: { algorithm: 'HS256', expiresIn: 900 },
          verifyOptions: { algorithms: ['HS256'] },
        }),
      ],
      providers: [
        JwtAuthGuard,
        AccessTokenService,
        {
          provide: authConfig.KEY,
          useValue: { jwtSecret: SECRET, accessTtlSeconds: 900 },
        },
      ],
    }).compile();

    guard = moduleRef.get(JwtAuthGuard);
    tokens = moduleRef.get(AccessTokenService);
    jwt = moduleRef.get(JwtService);
  });

  it('attaches the subject of a valid token to the request', async () => {
    const { accessToken } = await tokens.issue('user-1');
    const { context, request } = contextFor(`Bearer ${accessToken}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.authenticatedUserId).toBe('user-1');
  });

  it.each([
    ['no Authorization header', undefined],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty bearer token', 'Bearer    '],
  ])('refuses %s as missing', async (_label, header) => {
    const { context, request } = contextFor(header);

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Missing access token'),
    );
    expect(request.authenticatedUserId).toBeUndefined();
  });

  it.each([
    ['garbage', 'not.a.token'],
    ['a token from another secret', 'other'],
    ['an expired token', 'expired'],
  ])('refuses %s as invalid, and attaches nothing', async (_label, kind) => {
    const token =
      kind === 'other'
        ? await new JwtService({ secret: `${SECRET}-other` }).signAsync({
            sub: 'user-1',
          })
        : kind === 'expired'
          ? await jwt.signAsync({ sub: 'user-1' }, { expiresIn: -10 })
          : kind;
    const { context, request } = contextFor(`Bearer ${token}`);

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Invalid access token'),
    );
    expect(request.authenticatedUserId).toBeUndefined();
  });
});
