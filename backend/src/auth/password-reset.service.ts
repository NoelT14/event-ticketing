import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { createHash } from 'node:crypto';
import { DataSource, LessThan } from 'typeorm';
import { authConfig } from '../config/auth.config.js';
import { mailConfig } from '../config/mail.config.js';
import { MailService } from '../mail/mail.service.js';
import { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { generateOpaqueToken, hashOpaqueToken } from './opaque-token.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJob,
  QUEUE_ADD_TIMEOUT_MS,
  RESET_EMAIL_COOLDOWN_MS,
  SEND_RESET_LINK,
} from './password-reset.constants.js';
import { PasswordService } from './password.service.js';
import { RefreshTokenService } from './refresh-token.service.js';

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectQueue(PASSWORD_RESET_QUEUE)
    private readonly queue: Queue<PasswordResetJob>,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
    @Inject(mailConfig.KEY)
    private readonly mail: ConfigType<typeof mailConfig>,
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly mailService: MailService,
  ) {}

  // Only queues the address: every address costs the same work and gets the same answer.
  async request(email: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;

    // ioredis holds commands while Redis is down, so add() alone never settles.
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `queue.add timed out after ${String(QUEUE_ADD_TIMEOUT_MS)} ms`,
            ),
          ),
        QUEUE_ADD_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([
        this.queue.add(
          SEND_RESET_LINK,
          { email },
          {
            // Hashed: the address stays out of the Redis key.
            deduplication: {
              id: createHash('sha256').update(email).digest('hex'),
              ttl: RESET_EMAIL_COOLDOWN_MS,
            },
          },
        ),
        timedOut,
      ]);
    } catch (error) {
      this.logger.error(
        'Could not queue a password reset',
        error instanceof Error ? error.stack : String(error),
      );

      // Nothing was done yet, so failing is honest, and it is the same 503 for every address.
      throw new ServiceUnavailableException(
        'Password reset is unavailable, try again shortly',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // Runs in the worker. False when no account uses the address.
  async sendLink(email: string): Promise<boolean> {
    const user = await this.usersService.findByEmail(email);

    if (user === null) {
      return false;
    }

    const token = generateOpaqueToken();

    await this.dataSource.transaction(async (manager) => {
      const tokens = manager.getRepository(PasswordResetToken);

      // Only the newest link works: asking again kills every earlier one.
      await tokens.delete({ userId: user.id });
      await tokens.insert({
        userId: user.id,
        tokenHash: hashOpaqueToken(token),
        expiresAt: new Date(
          Date.now() + this.auth.passwordResetTtlMinutes * 60 * 1000,
        ),
      });
    });

    const link = new URL('/reset-password', this.mail.frontendUrl);

    // A fragment never reaches a server: not in access logs, not in a Referer header.
    link.hash = `token=${token}`;

    // After the commit. A failed send is retried with a fresh token, which kills this one.
    await this.mailService.send({
      to: user.email,
      subject: 'Reset your password',
      text: [
        'Someone asked to reset the password of the account registered with this address.',
        '',
        `Open this link within ${String(this.auth.passwordResetTtlMinutes)} minutes to choose a new password:`,
        link.toString(),
        '',
        'If it was not you, ignore this email. Your password stays as it is.',
      ].join('\n'),
    });

    return true;
  }

  async confirm(token: string, password: string): Promise<void> {
    // Before the transaction: argon2 is slow and must not hold a connection open.
    const passwordHash = await this.passwordService.hash(password);

    const owner = await this.dataSource.transaction(async (manager) => {
      // One statement decides, so a used, expired or unknown token and a lost race all match nothing.
      const { raw } = await manager
        .createQueryBuilder()
        .update(PasswordResetToken)
        .set({ usedAt: new Date() })
        .where('token_hash = :tokenHash', {
          tokenHash: hashOpaqueToken(token),
        })
        .andWhere('used_at IS NULL')
        .andWhere('expires_at > :now', { now: new Date() })
        .returning('user_id')
        .execute();
      const rows: { user_id: string }[] = raw;
      const userId = rows[0]?.user_id;

      if (userId === undefined) {
        return null;
      }

      await manager.getRepository(User).update({ id: userId }, { passwordHash });

      // Every session ends, the owner's and a thief's alike.
      await this.refreshTokenService.revokeAllForUser(manager, userId);

      return userId;
    });

    // One message for every cause, so a caller learns nothing about the token.
    if (owner === null) {
      throw new BadRequestException('Invalid or expired reset link');
    }
  }

  async purgeExpired(): Promise<number> {
    const { affected } = await this.dataSource
      .getRepository(PasswordResetToken)
      .delete({ expiresAt: LessThan(new Date()) });

    return affected ?? 0;
  }
}
