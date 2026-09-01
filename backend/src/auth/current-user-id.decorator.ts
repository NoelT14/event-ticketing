import {
  createParamDecorator,
  type ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from './authenticated-request.js';

export const CurrentUserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userId = request.authenticatedUserId;

    // Only reachable if the route forgot @UseGuards(JwtAuthGuard).
    if (userId === undefined) {
      throw new InternalServerErrorException(
        'Route is not protected by JwtAuthGuard',
      );
    }

    return userId;
  },
);
