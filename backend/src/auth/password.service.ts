import { Injectable } from '@nestjs/common';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

/**
 * The OWASP argon2id baseline: 19 MiB of memory, 2 iterations, 1 thread.
 *
 * These happen to be the library's own defaults, but they are passed explicitly
 * so a future version changing its defaults cannot silently weaken hashing here.
 *
 * The algorithm is deliberately NOT passed. @node-rs/argon2 exposes it as an
 * ambient `const enum`, which TypeScript forbids referencing while
 * `isolatedModules` is on. argon2id is its default, and rather than trust that,
 * the unit test asserts the produced hash really does start with `$argon2id$`.
 */
const HASH_OPTIONS = {
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
} as const;

@Injectable()
export class PasswordService {
    async hash(plain: string): Promise<string> {
        return argon2Hash(plain, HASH_OPTIONS);
    }


    async verify(hashed: string, plain: string): Promise<boolean> {
        return argon2Verify(hashed, plain);
    }
}
