import {
    type CanActivate,
    type ExecutionContext,
    ForbiddenException,
    Injectable,
    InternalServerErrorException,
    UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../users/role.js';
import { UsersService } from '../users/users.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';
import { ROLES_METADATA_KEY } from './roles.decorator.js';

@Injectable()
export class RolesGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly usersService: UsersService,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const required = this.reflector.getAllAndOverride<Role[] | undefined>(
            ROLES_METADATA_KEY,
            [context.getHandler(), context.getClass()],
        );

        if (required === undefined || required.length === 0) {
            return true;
        }

        const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
        const userId = request.authenticatedUserId;

        // Only reachable if JwtAuthGuard did not run first.
        if (userId === undefined) {
            throw new InternalServerErrorException(
                'RolesGuard requires JwtAuthGuard',
            );
        }

        const user = await this.usersService.findById(userId);

        if (user === null) {
            throw new UnauthorizedException('Account no longer exists');
        }

        if (!required.includes(user.role)) {
            throw new ForbiddenException('Insufficient role');
        }

        // Published so ownership checks do not have to load the same user again.
        request.authenticatedUser = {
            id: user.id,
            role: user.role,
            organizationId: user.organizationId,
        };

        return true;
    }
}
