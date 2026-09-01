import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AccessTokenService } from './access-token.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';

const BEARER_PREFIX = 'Bearer ';

function extractBearerToken(request: AuthenticatedRequest): string | null {
  const header = request.headers.authorization;

  if (typeof header !== 'string' || !header.startsWith(BEARER_PREFIX)) {
    return null;
  }

  const token = header.slice(BEARER_PREFIX.length).trim();

  return token.length > 0 ? token : null;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly accessTokenService: AccessTokenService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request);

    if (token === null) {
      throw new UnauthorizedException('Missing access token');
    }

    try {
      const payload = await this.accessTokenService.verify(token);

      // The only place an identity is ever attached to a request.
      request.authenticatedUserId = payload.sub;
    } catch {
      throw new UnauthorizedException('Invalid access token');
    }

    return true;
  }
}
