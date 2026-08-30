import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const passwords = new PasswordService();
  const plain = 'correct horse battery staple';

  it('produces an argon2id hash with the expected cost parameters', async () => {
    const hashed = await passwords.hash(plain);

    // Asserted rather than assumed: argon2id is the library's default and is
    // never named in our code, because `isolatedModules` forbids referencing
    // its ambient const enum.
    expect(hashed.startsWith('$argon2id$')).toBe(true);
    expect(hashed).toContain('m=19456,t=2,p=1');
  });

  it('produces a different hash each time for the same password', async () => {
    const [first, second] = await Promise.all([
      passwords.hash(plain),
      passwords.hash(plain),
    ]);

    // Different salts. Cracking one stored password must not crack another.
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
});
