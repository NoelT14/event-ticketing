import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Organization } from '../organization/organization.entity.js';
import { User } from './user.entity.js';
import { UsersService } from './users.service.js';

@Module({
  // forFeature is what registers the entity with the connection, which is why
  // `autoLoadEntities` works without any glob paths. Organization is User's
  // relation target, needed wherever this module loads without OrganizationModule.
  imports: [TypeOrmModule.forFeature([User, Organization])],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
