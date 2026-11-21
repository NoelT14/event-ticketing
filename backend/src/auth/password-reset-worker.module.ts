import { Module } from '@nestjs/common';
import { AuthModule } from './auth.module.js';
import { PasswordResetProcessor } from './password-reset.processor.js';

// The queue is registered in AuthModule, where the API adds to it.
@Module({
  imports: [AuthModule],
  providers: [PasswordResetProcessor],
})
export class PasswordResetWorkerModule {}
