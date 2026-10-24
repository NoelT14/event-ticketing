import { plainToInstance } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsString,
  IsUUID,
  Min,
  validateSync,
} from 'class-validator';

export interface EventEnvelope {
  eventId: string;
  eventType: string;
  version: number;
  occurredAt: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

// A message no retry can fix: it goes straight to the dead-letter topic.
export class PoisonMessageError extends Error {}

class EventEnvelopeSchema implements EventEnvelope {
  @IsUUID()
  eventId: string;

  @IsString()
  @IsNotEmpty()
  eventType: string;

  @IsInt()
  @Min(1)
  version: number;

  @IsISO8601()
  occurredAt: string;

  @IsUUID()
  aggregateId: string;

  @IsObject()
  payload: Record<string, unknown>;
}

export function parseEnvelope(value: Buffer | null): EventEnvelope {
  if (value === null) {
    throw new PoisonMessageError('Message has no value');
  }

  let raw: unknown;

  try {
    raw = JSON.parse(value.toString('utf8'));
  } catch {
    throw new PoisonMessageError('Message is not JSON');
  }

  return validated(EventEnvelopeSchema, raw);
}

export function validatePayload<T extends object>(
  envelope: EventEnvelope,
  schema: new () => T,
): T {
  return validated(schema, envelope.payload);
}

export function unsupportedVersion(
  envelope: EventEnvelope,
): PoisonMessageError {
  return new PoisonMessageError(
    `${envelope.eventType} v${String(envelope.version)} is not supported`,
  );
}

function validated<T extends object>(schema: new () => T, raw: unknown): T {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new PoisonMessageError(`${schema.name} expects an object`);
  }

  const instance = plainToInstance(schema, raw);
  // Unknown fields are dropped, not rejected: a newer producer may add some.
  const errors = validateSync(instance, { whitelist: true });

  if (errors.length > 0) {
    throw new PoisonMessageError(
      `Invalid ${schema.name}: ${errors.map((error) => error.property).join(', ')}`,
    );
  }

  return instance;
}
