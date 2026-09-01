import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { authConfig } from '../config/auth.config.js';

export interface AccessTokenPayload {
  sub: string;
}

export interface IssuedAccessToken {
  accessToken: string;
  expiresIn: number;
}

function isAccessTokenPayload(value: unknown): value is AccessTokenPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { sub?: unknown };

  return typeof candidate.sub === 'string' && candidate.sub.length > 0;
}

@Injectable()
export class AccessTokenService {
  constructor(
    private readonly jwtService: JwtService,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
  ) {}

  async issue(userId: string): Promise<IssuedAccessToken> {
    const accessToken = await this.jwtService.signAsync({ sub: userId });

    return { accessToken, expiresIn: this.auth.accessTtlSeconds };
  }

  async verify(token: string): Promise<AccessTokenPayload> {
    const payload: unknown = await this.jwtService.verifyAsync(token);

    if (!isAccessTokenPayload(payload)) {
      throw new Error('Access token payload has no subject');
    }

    return payload;
  }
}
