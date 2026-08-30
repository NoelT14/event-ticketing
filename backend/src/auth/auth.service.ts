import { ConflictException, Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../database/postgres-error.js';
import { UsersService } from '../users/users.service.js';
import type { RegisterDto } from './dto/register.dto.js';
import { toUserResponse, type UserResponse } from './dto/user.response.js';
import { PasswordService } from './password.service.js';

const EMAIL_UNIQUE_INDEX = 'users_email_unique';

@Injectable()
export class AuthService {
    constructor(
        private readonly usersService: UsersService,
        private readonly passwordService: PasswordService,
    ) { }

    async register(registerDto: RegisterDto): Promise<UserResponse> {

        const passwordHash = await this.passwordService.hash(registerDto.password);

        try {
            // No "does this email exist?" check first. Two concurrent registrations
            // can both pass such a check and both proceed to insert; the check only
            // narrows the race, it does not close it. The unique constraint is the
            // only thing that actually holds, so we let it decide and translate the
            // failure.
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
}
