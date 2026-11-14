import {
  ConflictException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QueryFailedError } from 'typeorm';
import { Role } from '../users/role.js';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { AccessTokenService } from './access-token.service.js';
import { AuthService } from './auth.service.js';
import { PasswordService } from './password.service.js';
import {
  type RotationOutcome,
  RefreshTokenService,
} from './refresh-token.service.js';

const PASSWORD = 'a-long-enough-password';

const user: User = {
  id: 'user-1',
  email: 'someone@example.com',
  passwordHash: 'stored-hash',
  role: Role.User,
  organizationId: null,
  organization: null,
  credits: 100,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const issuedAccess = { accessToken: 'access', expiresIn: 900 };
const issuedRefresh = { value: 'refresh', expiresAt: new Date() };

function uniqueViolation(constraint: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO users',
    [],
    Object.assign(new Error('duplicate key value'), { code: '23505', constraint }),
  );
}

// Stubs answer with canned values; the vi.fn() wrappers double as mocks we can ask about calls.
function collaborators() {
  return {
    users: {
      create: vi.fn((): Promise<User> => Promise.resolve(user)),
      findByEmailWithPasswordHash: vi.fn(
        (): Promise<User | null> => Promise.resolve(user),
      ),
      findById: vi.fn((): Promise<User | null> => Promise.resolve(user)),
    },
    passwords: {
      hash: vi.fn(() => Promise.resolve('new-hash')),
      verifyAgainst: vi.fn(() => Promise.resolve(true)),
    },
    accessTokens: {
      issue: vi.fn(() => Promise.resolve(issuedAccess)),
    },
    refreshTokens: {
      rotate: vi.fn(
        (): Promise<RotationOutcome> =>
          Promise.resolve({
            kind: 'rotated',
            userId: user.id,
            refreshToken: issuedRefresh,
          }),
      ),
      issueForNewSession: vi.fn(() => Promise.resolve(issuedRefresh)),
      revokeFamily: vi.fn(() => Promise.resolve()),
    },
  };
}

describe('AuthService', () => {
  let fakes: ReturnType<typeof collaborators>;
  let auth: AuthService;

  beforeEach(async () => {
    fakes = collaborators();

    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: fakes.users },
        { provide: PasswordService, useValue: fakes.passwords },
        { provide: AccessTokenService, useValue: fakes.accessTokens },
        { provide: RefreshTokenService, useValue: fakes.refreshTokens },
      ],
    }).compile();

    Logger.overrideLogger(false);
    auth = moduleRef.get(AuthService);
  });

  async function loginError(): Promise<unknown> {
    return auth.login({ email: user.email, password: PASSWORD }).then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  describe('login', () => {
    it('issues an access token and a refresh token for the right password', async () => {
      const session = await auth.login({ email: user.email, password: PASSWORD });

      expect(session).toEqual({
        accessToken: issuedAccess,
        refreshToken: issuedRefresh,
      });
      expect(fakes.passwords.verifyAgainst).toHaveBeenCalledWith(
        'stored-hash',
        PASSWORD,
      );
      expect(fakes.refreshTokens.issueForNewSession).toHaveBeenCalledWith(
        user.id,
      );
    });

    it('still runs the password check for an unknown account', async () => {
      fakes.users.findByEmailWithPasswordHash.mockResolvedValue(null);
      fakes.passwords.verifyAgainst.mockResolvedValue(false);

      await loginError();

      // Skipping it makes an unknown account answer in ~1 ms: an enumeration oracle.
      expect(fakes.passwords.verifyAgainst).toHaveBeenCalledExactlyOnceWith(
        undefined,
        PASSWORD,
      );
    });

    it('answers an unknown account exactly as a wrong password', async () => {
      fakes.passwords.verifyAgainst.mockResolvedValue(false);
      const wrongPassword = await loginError();

      fakes.users.findByEmailWithPasswordHash.mockResolvedValue(null);
      const unknownAccount = await loginError();

      expect(wrongPassword).toBeInstanceOf(UnauthorizedException);
      expect(unknownAccount).toEqual(wrongPassword);
      expect(fakes.accessTokens.issue).not.toHaveBeenCalled();
      expect(fakes.refreshTokens.issueForNewSession).not.toHaveBeenCalled();
    });
  });

  describe('register', () => {
    it('stores the hash, never the password, and returns no hash', async () => {
      const response = await auth.register({
        email: user.email,
        password: PASSWORD,
      });

      expect(fakes.users.create).toHaveBeenCalledWith(user.email, 'new-hash');
      expect(response).not.toHaveProperty('passwordHash');
    });

    it('turns the email unique violation into a 409', async () => {
      fakes.users.create.mockRejectedValue(uniqueViolation('users_email_unique'));

      await expect(
        auth.register({ email: user.email, password: PASSWORD }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('lets any other unique violation through, so it stays a 500', async () => {
      const unexpected = uniqueViolation('some_other_unique');
      fakes.users.create.mockRejectedValue(unexpected);

      await expect(
        auth.register({ email: user.email, password: PASSWORD }),
      ).rejects.toBe(unexpected);
    });
  });

  describe('refresh', () => {
    it('refuses a missing cookie without touching the token store', async () => {
      await expect(auth.refresh(undefined)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(fakes.refreshTokens.rotate).not.toHaveBeenCalled();
    });

    it.each<RotationOutcome>([{ kind: 'invalid' }, { kind: 'reuse' }])(
      'refuses a $kind token and issues nothing',
      async (outcome) => {
        fakes.refreshTokens.rotate.mockResolvedValue(outcome);

        await expect(auth.refresh('presented')).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        expect(fakes.accessTokens.issue).not.toHaveBeenCalled();
      },
    );

    it('issues an access token for the user the rotated token belongs to', async () => {
      const session = await auth.refresh('presented');

      expect(fakes.accessTokens.issue).toHaveBeenCalledWith(user.id);
      expect(session.refreshToken).toBe(issuedRefresh);
    });
  });

  it('refuses a valid token whose account no longer exists', async () => {
    fakes.users.findById.mockResolvedValue(null);

    await expect(auth.me(user.id)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
