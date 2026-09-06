import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { OrganizationModule } from '../organization/organization.module.js';
import { Event } from './event.entity.js';
import { EventController } from './event.controller.js';
import { EventService } from './event.service.js';
import { OrganizationEventController } from './organization-event.controller.js';

// AuthModule because @UseGuards builds the guards in THIS module's injector,
// so their dependencies have to be reachable from here.
@Module({
  imports: [TypeOrmModule.forFeature([Event]), AuthModule, OrganizationModule],
  controllers: [OrganizationEventController, EventController],
  providers: [EventService],
  exports: [EventService],
})
export class EventModule {}
