import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

const TRUST_PROXY_ENTRY = String.raw`(loopback|linklocal|uniquelocal|\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?)`;
export const TRUST_PROXY_PATTERN = new RegExp(
  `^${TRUST_PROXY_ENTRY}(\\s*,\\s*${TRUST_PROXY_ENTRY})*$`,
);

export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

/**
 * The shape of every environment variable this application requires.
 *
 * Conversion is explicit on purpose. Environment values are always strings, and
 * class-transformer's implicit conversion is surprising: `Boolean('false')` is
 * `true`, which would silently invert every boolean flag. Numbers use
 * `@Type(() => Number)`, booleans use an explicit `@Transform`.
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  POSTGRES_PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_USER: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_PASSWORD: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_DB: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  DB_POOL_MAX: number;

  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  DB_LOGGING: boolean;

  @IsString()
  @MinLength(32)
  JWT_SECRET: string;

  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(3600)
  JWT_ACCESS_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  REFRESH_TOKEN_TTL_DAYS: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  STARTING_CREDITS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  RESERVATION_TTL_MINUTES: number;

  @IsString()
  @IsNotEmpty()
  REDIS_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_DETAIL_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_MISSING_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  RATE_LIMIT_WINDOW_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_MAX: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_AUTH_MAX: number;

  // Comma-separated host:port list.
  @IsString()
  @IsNotEmpty()
  KAFKA_BROKERS: string;

  @IsString()
  @IsNotEmpty()
  SMTP_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  SMTP_PORT: number;

  @IsEmail()
  MAIL_FROM: string;

  // Links in emails are built from this, never from a request's Host header.
  @IsUrl({
    protocols: ['http', 'https'],
    require_protocol: true,
    require_tld: false,
  })
  FRONTEND_URL: string;

  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(120)
  PASSWORD_RESET_TTL_MINUTES: number;

  // Optional: who may set X-Forwarded-For. An address, a subnet or a preset; never `true` or a hop count.
  @IsOptional()
  @Matches(TRUST_PROXY_PATTERN)
  TRUST_PROXY?: string;
}

/**
 * Runs at boot, before anything else is constructed. Failing here is the point:
 * a missing or malformed variable should stop the process immediately, not
 * surface later as a confusing runtime error on the first request that needs it.
 */
export function validateEnv(
  raw: Record<string, unknown>,
): EnvironmentVariables {
  const parsed = plainToInstance(EnvironmentVariables, raw);
  const errors = validateSync(parsed, { skipMissingProperties: false });

  if (errors.length > 0) {
    const report = errors
      .map((error) => {
        const constraints = Object.values(error.constraints ?? {}).join('; ');
        return `  ${error.property}: ${constraints}`;
      })
      .join('\n');

    throw new Error(`Invalid environment configuration:\n${report}`);
  }

  return parsed;
}
