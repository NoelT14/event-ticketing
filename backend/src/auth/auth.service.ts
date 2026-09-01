import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { isUniqueViolation } from '../database/postgres-error.js';
import { UsersService } from '../users/users.service.js';
import {
  AccessTokenService,
  type IssuedAccessToken,
} from './access-token.service.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import { toUserResponse, type UserResponse } from './dto/user.response.js';
import { PasswordService } from './password.service.js';
import {
  type IssuedRefreshToken,
  RefreshTokenService,
} from './refresh-token.service.js';

const EMAIL_UNIQUE_INDEX = 'users_email_unique';

export interface AuthSession {
  accessToken: IssuedAccessToken;
  refreshToken: IssuedRefreshToken;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly accessTokenService: AccessTokenService,
    private readonly refreshTokenService: RefreshTokenService,
  ) {}

  async register(registerDto: RegisterDto): Promise<UserResponse> {
    const passwordHash = await this.passwordService.hash(registerDto.password);

    try {
      // No pre-check: only the unique constraint actually closes the race.
      const user = await this.usersService.create(
        registerDto.email,
        passwordHash,
      );

      return toUserResponse(user);
    } catch (error) {
      if (isUniqueViolation(error, EMAIL_UNIQUE_INDEX)) {
        throw new ConflictException('Email already registered');
      }

      throw error;
    }
  }

  async login(loginDto: LoginDto): Promise<AuthSession> {
    const user = await this.usersService.findByEmailWithPasswordHash(
      loginDto.email,
    );

    const passwordMatches = await this.passwordService.verifyAgainst(
      user?.passwordHash,
      loginDto.password,
    );

    // One message for both causes: a specific one enumerates accounts.
    if (user === null || !passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.issueSession(user.id);
  }

  async refresh(presented: string | undefined): Promise<AuthSession> {
    if (presented === undefined) {
      throw new UnauthorizedException('Missing refresh token');
    }

    const outcome = await this.refreshTokenService.rotate(presented);

    // Thrown out here, not inside rotate's transaction: on reuse that
    // transaction has to commit the family revocation before we reject.
    if (outcome.kind !== 'rotated') {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const accessToken = await this.accessTokenService.issue(outcome.userId);

    return { accessToken, refreshToken: outcome.refreshToken };
  }

  async logout(presented: string | undefined): Promise<void> {
    if (presented === undefined) {
      return;
    }

    await this.refreshTokenService.revokeFamily(presented);
  }

  async me(userId: string): Promise<UserResponse> {
    const user = await this.usersService.findById(userId);

    // Valid token for an account deleted since it was issued.
    if (user === null) {
      throw new UnauthorizedException('Account no longer exists');
    }

    return toUserResponse(user);
  }

  private async issueSession(userId: string): Promise<AuthSession> {
    const accessToken = await this.accessTokenService.issue(userId);
    const refreshToken =
      await this.refreshTokenService.issueForNewSession(userId);

    return { accessToken, refreshToken };
  }
}
