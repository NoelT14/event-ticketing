import { NestFactory } from '@nestjs/core';
import { MIN_PASSWORD_LENGTH } from '../auth/password-policy.js';
import { PasswordService } from '../auth/password.service.js';
import { requiredEnv } from '../config/required-env.js';
import { Role } from '../users/role.js';
import { UsersService } from '../users/users.service.js';
import { SeedModule } from './seed.module.js';

async function main(): Promise<void> {
  // Context first: ConfigModule is what loads the root .env into process.env,
  // so ADMIN_EMAIL does not exist until after this line.
  const context = await NestFactory.createApplicationContext(SeedModule, {
    logger: ['error', 'warn'],
  });

  try {
    const email = requiredEnv('ADMIN_EMAIL').trim().toLowerCase();
    const password = requiredEnv('ADMIN_PASSWORD');

    // The most privileged account must not be the one account whose password
    // the register endpoint would have refused.
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(
        `ADMIN_PASSWORD must be at least ${String(MIN_PASSWORD_LENGTH)} characters.`,
      );
    }

    const users = context.get(UsersService);
    const existing = await users.findByEmail(email);

    if (existing !== null) {
      await users.setRole(existing.id, Role.Admin);
      console.log(`Promoted ${email} to ADMIN`);
      return;
    }

    const passwordHash = await context.get(PasswordService).hash(password);
    await users.create(email, passwordHash, Role.Admin);
    console.log(`Created ADMIN ${email}`);
  } finally {
    await context.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
