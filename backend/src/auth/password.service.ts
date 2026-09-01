import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

// OWASP argon2id baseline. argon2id is the library default; the spec asserts it.
const HASH_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordService implements OnModuleInit {
  private dummyHash: string;

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hash(randomBytes(32).toString('base64url'));
  }

  async hash(plain: string): Promise<string> {
    return argon2Hash(plain, HASH_OPTIONS);
  }

  async verify(hashed: string, plain: string): Promise<boolean> {
    return argon2Verify(hashed, plain);
  }

  // Burns equal work when there is no user, so timing cannot enumerate accounts.
  async verifyAgainst(
    hashed: string | undefined,
    plain: string,
  ): Promise<boolean> {
    const matches = await argon2Verify(hashed ?? this.dummyHash, plain);

    return hashed === undefined ? false : matches;
  }
}
