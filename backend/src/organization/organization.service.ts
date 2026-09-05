import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { Organization } from './organization.entity.js';
import { isUniqueViolation } from '../database/postgres-error.js';
import { NotFoundError } from 'rxjs';
import { User } from '../users/user.entity.js';
import { Role } from '../users/role.js';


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

            const organization = await manager.getRepository(Organization)
                .findOne({ where: { id: organizationId } })

            if (organization === null) {
                throw new NotFoundException('Organization not found')
            }

            const users = await manager.getRepository(User);
            const targetUser = await users.findOne({ where: { id: userId } });

            if (targetUser === null) throw new NotFoundException('User not Found')

            if (targetUser.role === Role.Admin) {
                throw new ConflictException('Cannot reassign an administrator');
            }

            // An ORGANIZER must always have an organization,
            // so update both fields together.
            await users.update(
                { id: userId },
                { role: Role.Organizer, organizationId })
        })

    }

}
