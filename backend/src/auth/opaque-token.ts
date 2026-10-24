import { createHash, randomBytes } from 'node:crypto';

export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

// SHA-256, not argon2: this is 256 bits of entropy, not a guessable password.
export function hashOpaqueToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
