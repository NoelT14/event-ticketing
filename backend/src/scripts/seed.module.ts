import { Module } from '@nestjs/common';
import { PasswordService } from '../auth/password.service.js';
import { CoreModule } from '../core.module.js';
import { UsersModule } from '../users/users.module.js';

// Only what seeding needs: no HTTP, no queue workers, no Kafka.
@Module({
  imports: [CoreModule, UsersModule],
  providers: [PasswordService],
})
export class SeedModule {}
