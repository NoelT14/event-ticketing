import 'reflect-metadata';
import { validateEnv } from './env.validation.js';

// The values of .env.example, as strings, the way process.env holds them.
const VALID: Record<string, string> = {
  NODE_ENV: 'development',
  PORT: '3000',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'ticketing',
  POSTGRES_PASSWORD: 'change_me_locally',
  POSTGRES_DB: 'ticketing',
  DB_POOL_MAX: '10',
  DB_LOGGING: 'false',
  JWT_SECRET: 'a-generated-value-that-is-at-least-32-chars',
  JWT_ACCESS_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '7',
  STARTING_CREDITS: '100',
  RESERVATION_TTL_MINUTES: '15',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  CACHE_TTL_SECONDS: '30',
  CACHE_DETAIL_TTL_SECONDS: '10',
  CACHE_MISSING_TTL_SECONDS: '10',
  RATE_LIMIT_WINDOW_SECONDS: '60',
  RATE_LIMIT_MAX: '120',
  RATE_LIMIT_AUTH_MAX: '10',
  KAFKA_BROKERS: '127.0.0.1:9092',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1025',
  MAIL_FROM: 'no-reply@event-ticketing.local',
  FRONTEND_URL: 'http://localhost:5173',
  PASSWORD_RESET_TTL_MINUTES: '30',
};

function without(name: string): Record<string, string> {
  const copy = { ...VALID };
  delete copy[name];
  return copy;
}

describe('validateEnv', () => {
  it('accepts .env.example and converts the strings it needs as numbers', () => {
    const env = validateEnv(VALID);

    expect(env.DB_POOL_MAX).toBe(10);
    expect(env.DB_LOGGING).toBe(false);
  });

  it('reports every broken variable at once, by name', () => {
    expect(() =>
      validateEnv({ ...without('JWT_SECRET'), DB_POOL_MAX: 'ten' }),
    ).toThrow(/Invalid environment configuration:[\s\S]*DB_POOL_MAX[\s\S]*JWT_SECRET/);
  });

  it.each([
    ['a JWT secret short enough to brute-force', { JWT_SECRET: 'short-secret' }],
    ['an access token that lives a day', { JWT_ACCESS_TTL_SECONDS: '86400' }],
    ['an environment name nobody handles', { NODE_ENV: 'staging' }],
  ])('refuses %s', (_label, override) => {
    expect(() => validateEnv({ ...VALID, ...override })).toThrow(
      new RegExp(Object.keys(override)[0] ?? ''),
    );
  });

  it.each(['172.30.10.10', '172.30.10.0/24', 'loopback', 'loopback, 172.30.10.10'])(
    'accepts TRUST_PROXY %j',
    (value) => {
      expect(validateEnv({ ...VALID, TRUST_PROXY: value }).TRUST_PROXY).toBe(value);
    },
  );

  it('needs no TRUST_PROXY at all, the development default', () => {
    expect(validateEnv(VALID).TRUST_PROXY).toBeUndefined();
  });

  it.each(['true', '1', '*', '', '172.30.10.10/'])('refuses TRUST_PROXY %j', (value) => {
    expect(() => validateEnv({ ...VALID, TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
  });
});
