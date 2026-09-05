import {
    createParamDecorator,
    type ExecutionContext,
    InternalServerErrorException,
} from '@nestjs/common';
import type {
    AuthenticatedRequest,
    AuthenticatedUser,
} from './authenticated-request.js';

export const CurrentUser = createParamDecorator(
    (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
        const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
        const user = request.authenticatedUser;

        // Only reachable if the route has no @Roles, so RolesGuard never loaded it.
        if (user === undefined) {
            throw new InternalServerErrorException(
                'Route must declare @Roles for @CurrentUser to be populated',
            );
        }

        return user;
    },
);
