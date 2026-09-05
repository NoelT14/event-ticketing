import {
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { isUniqueViolation } from '../database/postgres-error.js';
import { Role } from '../users/role.js';
import { User } from '../users/user.entity.js';
import { Organization } from './organization.entity.js';

const NAME_UNIQUE_INDEX = 'organizations_name_unique';

@Injectable()
export class OrganizationService {
    constructor(
        @InjectRepository(Organization)
        private readonly organizationsRepo: Repository<Organization>,
        @InjectDataSource()
        private readonly dataSource: DataSource,
    ) { }

    async create(name: string): Promise<Organization> {
        try {
            return await this.organizationsRepo.save(
                this.organizationsRepo.create({ name }),
            );
        } catch (error) {
            if (isUniqueViolation(error, NAME_UNIQUE_INDEX)) {
                throw new ConflictException('Organization name already taken');
            }

            throw error;
        }
    }

    async assignOrganizer(organizationId: string, userId: string): Promise<void> {

        await this.dataSource.transaction(async (manager) => {
            const organization = await manager
                .getRepository(Organization)
                .findOne({ where: { id: organizationId } });

            if (organization === null) {
                throw new NotFoundException('Organization not found');
            }

            const users = manager.getRepository(User);
            const targetUser = await users.findOne({ where: { id: userId } });

            if (targetUser === null) {
                throw new NotFoundException('User not found');
            }

            // Silently demoting an admin could leave nobody able to promote anyone.
            if (targetUser.role === Role.Admin) {
                throw new ConflictException('Cannot reassign an administrator');
            }

            // Both columns together: users_organizer_has_organization forbids an
            // ORGANIZER with no organization, so setting the role alone would fail.
            await users.update(
                { id: userId },
                { role: Role.Organizer, organizationId },
            );
        });
    }
}
