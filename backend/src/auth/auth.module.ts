import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authConfig } from '../config/auth.config.js';
import { mailConfig } from '../config/mail.config.js';
import { MailModule } from '../mail/mail.module.js';
import { UsersModule } from '../users/users.module.js';
import { AccessTokenService } from './access-token.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import { PASSWORD_RESET_QUEUE } from './password-reset.constants.js';
import { PasswordResetProcessor } from './password-reset.processor.js';
import { PasswordResetService } from './password-reset.service.js';
import { PasswordService } from './password.service.js';
import { RefreshToken } from './refresh-token.entity.js';
import { RefreshTokenService } from './refresh-token.service.js';
import { RolesGuard } from './roles.guard.js';

@Module({
  imports: [
    UsersModule,
    MailModule,
    ConfigModule.forFeature(authConfig),
    ConfigModule.forFeature(mailConfig),
    TypeOrmModule.forFeature([RefreshToken, PasswordResetToken]),
    // The root defaults: three attempts with exponential backoff, a bounded history.
    BullModule.registerQueue({ name: PASSWORD_RESET_QUEUE }),

    JwtModule.registerAsync({
      inject: [authConfig.KEY],
      useFactory: (auth: ConfigType<typeof authConfig>): JwtModuleOptions => ({
        secret: auth.jwtSecret,
        signOptions: {
          algorithm: 'HS256',
          expiresIn: auth.accessTtlSeconds,
        },
        verifyOptions: {
          // Pinned: without this the token's own alg header is trusted.
          algorithms: ['HS256'],
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    AccessTokenService,
    RefreshTokenService,
    PasswordResetService,
    PasswordResetProcessor,
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [JwtAuthGuard, RolesGuard, AccessTokenService, UsersModule, RefreshTokenService, PasswordResetService],
})
export class AuthModule { }
