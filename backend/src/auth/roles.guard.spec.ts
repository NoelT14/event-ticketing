import {
  ForbiddenException,
  type ExecutionContext,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { Role } from '../users/role.js';
import type { User } from '../users/user.entity.js';
import type { UsersService } from '../users/users.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';
import { RolesGuard } from './roles.guard.js';

function buildUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    email: 'someone@example.com',
    passwordHash: 'hash',
    role: Role.User,
    organizationId: null,
    organization: null,
    credits: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function buildContext(
  request: Partial<AuthenticatedRequest>,
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

function buildGuard(
  required: Role[] | undefined,
  user: User | null,
): { guard: RolesGuard; findById: (id: string) => Promise<User | null> } {
  const reflector = {
    getAllAndOverride: () => required,
  } as unknown as Reflector;

  const findById = (): Promise<User | null> => Promise.resolve(user);
  const usersService = { findById } as unknown as UsersService;

  return { guard: new RolesGuard(reflector, usersService), findById };
}

describe('RolesGuard', () => {
  it('allows a route that declares no roles, without loading a user', async () => {
    const reflector = {
      getAllAndOverride: () => undefined,
    } as unknown as Reflector;

    const usersService = {
      findById: () => {
        throw new Error('should not be called');
      },
    } as unknown as UsersService;

    const guard = new RolesGuard(reflector, usersService);

    await expect(guard.canActivate(buildContext({}))).resolves.toBe(true);
  });

  it('allows a caller whose role is required, and publishes the user', async () => {
    const { guard } = buildGuard(
      [Role.Admin],
      buildUser({ role: Role.Admin, organizationId: 'org-1' }),
    );

    const request: Partial<AuthenticatedRequest> = {
      authenticatedUserId: 'user-1',
    };

    await expect(guard.canActivate(buildContext(request))).resolves.toBe(true);

    // Slice 3's ownership check reads this instead of querying again.
    expect(request.authenticatedUser).toEqual({
      id: 'user-1',
      role: Role.Admin,
      organizationId: 'org-1',
    });
  });

  it('refuses a caller whose role is not required', async () => {
    const { guard } = buildGuard([Role.Admin], buildUser({ role: Role.User }));

    await expect(
      guard.canActivate(buildContext({ authenticatedUserId: 'user-1' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('fails loudly when JwtAuthGuard did not run first', async () => {
    const { guard } = buildGuard([Role.Admin], buildUser());

    // A wiring bug of ours, not a client error, so 500 rather than 401.
    await expect(guard.canActivate(buildContext({}))).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });

  it('rejects a token for an account that no longer exists', async () => {
    const { guard } = buildGuard([Role.Admin], null);

    await expect(
      guard.canActivate(buildContext({ authenticatedUserId: 'gone' })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
