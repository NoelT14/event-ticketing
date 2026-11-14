import { IsInt, Min } from 'class-validator';
import {
  type EventEnvelope,
  parseEnvelope,
  PoisonMessageError,
  unsupportedVersion,
  validatePayload,
} from './event-envelope.js';

const VALID: EventEnvelope = {
  eventId: '0b8f8f3e-6a43-4a8e-9c1e-0f6a6f0e8b11',
  eventType: 'ReservationCreated',
  version: 1,
  occurredAt: '2026-11-02T10:00:00.000Z',
  aggregateId: '5d0f3c55-2b1f-4f3e-a2a4-3f1c8d2e9a77',
  payload: { quantity: 2 },
};

function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}

class QuantityPayload {
  @IsInt()
  @Min(1)
  quantity: number;
}

describe('parseEnvelope', () => {
  it('returns the envelope for a valid message', () => {
    expect(parseEnvelope(bytes(VALID))).toMatchObject(VALID);
  });

  it('drops unknown fields instead of rejecting them', () => {
    const parsed = parseEnvelope(bytes({ ...VALID, addedLater: true }));

    expect(parsed).not.toHaveProperty('addedLater');
  });

  it.each([
    ['a tombstone with no value', null],
    ['bytes that are not JSON', Buffer.from('{not json')],
    ['a JSON array', bytes([VALID])],
    ['a JSON string', bytes('ReservationCreated')],
  ])('treats %s as poison', (_label, value) => {
    expect(() => parseEnvelope(value)).toThrow(PoisonMessageError);
  });

  it.each([
    ['eventId', { eventId: 'not-a-uuid' }],
    ['eventType', { eventType: '' }],
    ['version', { version: 0 }],
    ['occurredAt', { occurredAt: 'yesterday' }],
    ['aggregateId', { aggregateId: 42 }],
    ['payload', { payload: 'quantity=2' }],
  ])('names %s when it is invalid', (field, override) => {
    expect(() => parseEnvelope(bytes({ ...VALID, ...override }))).toThrow(
      new RegExp(`Invalid EventEnvelopeSchema: .*${field}`),
    );
  });
});

describe('validatePayload', () => {
  it('returns the typed payload', () => {
    expect(validatePayload(VALID, QuantityPayload).quantity).toBe(2);
  });

  it('treats a payload that breaks its schema as poison', () => {
    const envelope = { ...VALID, payload: { quantity: 0 } };

    expect(() => validatePayload(envelope, QuantityPayload)).toThrow(
      PoisonMessageError,
    );
  });
});

describe('unsupportedVersion', () => {
  it('is poison, so the message is dead-lettered rather than retried', () => {
    const error = unsupportedVersion({ ...VALID, version: 9 });

    expect(error).toBeInstanceOf(PoisonMessageError);
    expect(error.message).toBe('ReservationCreated v9 is not supported');
  });
});
