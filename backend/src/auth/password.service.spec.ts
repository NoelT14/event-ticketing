import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const passwords = new PasswordService();
  const plain = 'correct horse battery staple';

  beforeAll(async () => {
    // Nest calls this in the running app; a plain `new` does not.
    await passwords.onModuleInit();
  });

  it('produces an argon2id hash with the expected cost parameters', async () => {
    const hashed = await passwords.hash(plain);

    // Asserted, not assumed: the algorithm is never named in our code.
    expect(hashed.startsWith('$argon2id$')).toBe(true);
    expect(hashed).toContain('m=19456,t=2,p=1');
  });

  it('produces a different hash each time for the same password', async () => {
    const [first, second] = await Promise.all([
      passwords.hash(plain),
      passwords.hash(plain),
    ]);

    expect(first).not.toBe(second);
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const hashed = await passwords.hash(plain);

    expect(await passwords.verify(hashed, plain)).toBe(true);
    expect(await passwords.verify(hashed, 'Correct horse battery staple')).toBe(
      false,
    );
  });

  it('never stores the password inside the hash', async () => {
    const hashed = await passwords.hash(plain);

    expect(hashed).not.toContain(plain);
  });

  it('returns false when there is no stored hash', async () => {
    expect(await passwords.verifyAgainst(undefined, 'anything at all')).toBe(
      false,
    );
  });

  it('verifies against a real stored hash', async () => {
    const hashed = await passwords.hash(plain);

    expect(await passwords.verifyAgainst(hashed, plain)).toBe(true);
    expect(await passwords.verifyAgainst(hashed, 'wrong')).toBe(false);
  });
});
