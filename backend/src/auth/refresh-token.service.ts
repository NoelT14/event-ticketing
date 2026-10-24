import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { authConfig } from '../config/auth.config.js';
import { generateOpaqueToken, hashOpaqueToken } from './opaque-token.js';
import { RefreshToken } from './refresh-token.entity.js';

export interface IssuedRefreshToken {
  value: string;
  expiresAt: Date;
}

export type RotationOutcome =
  | { kind: 'rotated'; userId: string; refreshToken: IssuedRefreshToken }
  | { kind: 'invalid' }
  | { kind: 'reuse' };

@Injectable()
export class RefreshTokenService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
  ) { }

  async issueForNewSession(userId: string): Promise<IssuedRefreshToken> {
    return this.create(this.dataSource.manager, userId, randomUUID());
  }

  async rotate(presented: string): Promise<RotationOutcome> {
    const tokenHash = hashOpaqueToken(presented);

    return this.dataSource.transaction<RotationOutcome>(async (manager) => {
      const repository = manager.getRepository(RefreshToken);

      // FOR UPDATE: serialises concurrent refreshes of the same token, so two
      // callers cannot both read it as unused and both rotate it.
      const existing = await repository.findOne({
        where: { tokenHash },
        lock: { mode: 'pessimistic_write' },
      });

      if (existing === null) {
        return { kind: 'invalid' };
      }

      if (existing.revokedAt !== null) {
        // Consumed already, and presented again: two parties hold this token.
        await repository.update(
          { familyId: existing.familyId, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );

        return { kind: 'reuse' };
      }

      if (existing.expiresAt.getTime() <= Date.now()) {
        return { kind: 'invalid' };
      }

      await repository.update({ id: existing.id }, { revokedAt: new Date() });

      const refreshToken = await this.create(
        manager,
        existing.userId,
        existing.familyId,
      );

      return { kind: 'rotated', userId: existing.userId, refreshToken };
    });
  }

  async revokeFamily(presented: string): Promise<void> {
    const repository = this.dataSource.getRepository(RefreshToken);

    const existing = await repository.findOne({
      where: { tokenHash: hashOpaqueToken(presented) },
    });

    if (existing === null) {
      return;
    }

    await repository.update(
      { familyId: existing.familyId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  async revokeAllForUser(manager: EntityManager, userId: string): Promise<void> {
    await manager
      .getRepository(RefreshToken)
      .update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  private async create(
    manager: EntityManager,
    userId: string,
    familyId: string,
  ): Promise<IssuedRefreshToken> {
    const value = generateOpaqueToken();
    const expiresAt = new Date(
      Date.now() + this.auth.refreshTtlDays * 24 * 60 * 60 * 1000,
    );

    await manager.getRepository(RefreshToken).insert({
      userId,
      familyId,
      tokenHash: hashOpaqueToken(value),
      expiresAt,
    });

    return { value, expiresAt };
  }

  async purgeExpired(): Promise<number> {
    const { affected } = await this.dataSource.getRepository(RefreshToken)
      .createQueryBuilder().delete()
      .where('expires_at < now()')
      .execute()

    return affected ?? 0;
  }
}
