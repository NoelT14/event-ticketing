import { fileURLToPath } from 'node:url';

// Ports of their own, so the browser tests never collide with a running dev server.
export const API_PORT = 3100;
export const WEB_PORT = 5174;
export const API_URL = `http://127.0.0.1:${String(API_PORT)}/api/v1`;

// Seeded by the backend web server; not the .env admin, which the backend e2e suites reuse.
export const BROWSER_ADMIN_EMAIL = 'browser-admin@example.com';
export const BROWSER_ADMIN_PASSWORD = 'browser-admin-password';

process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

export function requiredEnv(name: string): string {
  const value = process.env[name];

  if (value === undefined || value === '') {
    throw new Error(`Missing ${name} in the root .env`);
  }

  return value;
}
