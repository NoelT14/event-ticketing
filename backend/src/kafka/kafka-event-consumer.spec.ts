import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { Injectable, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type EventEnvelope, PoisonMessageError } from './event-envelope.js';
import { KafkaEventConsumer } from './kafka-event-consumer.js';
import { CONSUMER_MAX_ATTEMPTS } from './kafka.constants.js';
import { KafkaService } from './kafka.service.js';

const ENVELOPE: EventEnvelope = {
  eventId: '0b8f8f3e-6a43-4a8e-9c1e-0f6a6f0e8b11',
  eventType: 'ReservationCreated',
  version: 1,
  occurredAt: '2026-11-02T10:00:00.000Z',
  aggregateId: '5d0f3c55-2b1f-4f3e-a2a4-3f1c8d2e9a77',
  payload: {},
};

// Fake: records what the real client would have been asked to do.
class FakeConsumer {
  eachMessage: KafkaJS.EachMessageHandler | undefined;
  readonly commits: KafkaJS.TopicPartitionOffsetAndMetadata[][] = [];

  constructor(private readonly timeline: string[]) {}

  connect(): Promise<void> {
    return Promise.resolve();
  }

  subscribe(): Promise<void> {
    return Promise.resolve();
  }

  run(config: KafkaJS.ConsumerRunConfig): Promise<void> {
    this.eachMessage = config.eachMessage;
    return Promise.resolve();
  }

  commitOffsets(offsets: KafkaJS.TopicPartitionOffsetAndMetadata[]): Promise<void> {
    this.timeline.push('commit');
    this.commits.push(offsets);
    return Promise.resolve();
  }

  disconnect(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeKafka {
  readonly eventsTopic = 'events';
  readonly deadLetterTopic = 'events.dlq';
  readonly published: { topic: string; message: KafkaJS.Message }[] = [];
  readonly timeline: string[] = [];
  readonly client = new FakeConsumer(this.timeline);
  publishFails = false;

  consumer(): FakeConsumer {
    return this.client;
  }

  publish(topic: string, message: KafkaJS.Message): Promise<void> {
    if (this.publishFails) {
      return Promise.reject(new Error('broker unavailable'));
    }

    this.timeline.push(`publish ${topic}`);
    this.published.push({ topic, message });
    return Promise.resolve();
  }
}

@Injectable()
class TestConsumer extends KafkaEventConsumer {
  protected readonly groupName = 'test-group';
  readonly handle = vi.fn<(envelope: EventEnvelope) => Promise<void>>();

  constructor(kafka: KafkaService) {
    super(kafka);
  }
}

function kafkaMessage(value: Buffer | null): KafkaJS.KafkaMessage {
  return {
    key: Buffer.from(ENVELOPE.aggregateId),
    value,
    deserializedKey: { key: null, error: null },
    deserializedValue: { value: null, error: null },
    timestamp: '0',
    attributes: 0,
    offset: '41',
    size: 0,
  };
}

describe('KafkaEventConsumer', () => {
  let kafka: FakeKafka;
  let consumer: TestConsumer;

  beforeEach(async () => {
    vi.useFakeTimers();
    kafka = new FakeKafka();

    // DI is the seam: the consumer asks for KafkaService and gets the fake.
    const moduleRef = await Test.createTestingModule({
      providers: [TestConsumer, { provide: KafkaService, useValue: kafka }],
    }).compile();

    // After compile: the testing module installs a logger of its own.
    Logger.overrideLogger(false);
    consumer = moduleRef.get(TestConsumer);
    consumer.handle.mockImplementation(() => {
      kafka.timeline.push('handle');
      return Promise.resolve();
    });
    await consumer.onApplicationBootstrap();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Settles the delivery, fast-forwarding the backoff between attempts.
  async function deliver(value: Buffer | null): Promise<unknown> {
    const eachMessage = kafka.client.eachMessage;

    if (eachMessage === undefined) {
      throw new Error('The consumer never started');
    }

    const outcome = eachMessage({
      topic: 'events',
      partition: 2,
      message: kafkaMessage(value),
      heartbeat: () => Promise.resolve(),
      pause: () => () => undefined,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );

    await vi.runAllTimersAsync();

    return outcome;
  }

  const valid = Buffer.from(JSON.stringify(ENVELOPE));

  it('handles a valid message, then commits the next offset', async () => {
    await deliver(valid);

    expect(consumer.handle).toHaveBeenCalledWith(
      expect.objectContaining(ENVELOPE),
    );
    expect(kafka.client.commits).toEqual([
      [{ topic: 'events', partition: 2, offset: '42' }],
    ]);
    expect(kafka.timeline).toEqual(['handle', 'commit']);
  });

  it('retries a failing handler in place, and commits once it succeeds', async () => {
    consumer.handle
      .mockRejectedValueOnce(new Error('database blip'))
      .mockRejectedValueOnce(new Error('database blip'));

    await deliver(valid);

    expect(consumer.handle).toHaveBeenCalledTimes(3);
    expect(kafka.published).toEqual([]);
    expect(kafka.client.commits).toHaveLength(1);
  });

  it('dead-letters after the last attempt, with the original bytes, then commits', async () => {
    consumer.handle.mockRejectedValue(new Error('still failing'));

    await deliver(valid);

    expect(consumer.handle).toHaveBeenCalledTimes(CONSUMER_MAX_ATTEMPTS);
    expect(kafka.published).toEqual([
      {
        topic: 'events.dlq',
        message: {
          key: Buffer.from(ENVELOPE.aggregateId),
          value: valid,
          headers: {
            'x-original-topic': 'events',
            'x-original-partition': '2',
            'x-original-offset': '41',
            'x-consumer-group': 'test-group',
            'x-error': 'still failing',
          },
        },
      },
    ]);
    expect(kafka.timeline.slice(-2)).toEqual(['publish events.dlq', 'commit']);
  });

  it('does not retry a poison message', async () => {
    consumer.handle.mockRejectedValue(new PoisonMessageError('v9'));

    await deliver(valid);

    expect(consumer.handle).toHaveBeenCalledTimes(1);
    expect(kafka.published).toHaveLength(1);
    expect(kafka.client.commits).toHaveLength(1);
  });

  it('dead-letters bytes that are not an envelope, without calling the handler', async () => {
    await deliver(Buffer.from('{not json'));

    expect(consumer.handle).not.toHaveBeenCalled();
    expect(kafka.published[0]?.message.headers?.['x-error']).toBe(
      'Message is not JSON',
    );
    expect(kafka.client.commits).toHaveLength(1);
  });

  it('commits nothing when the dead letter cannot be written, so the message comes back', async () => {
    consumer.handle.mockRejectedValue(new PoisonMessageError('v9'));
    kafka.publishFails = true;

    const error = await deliver(valid);

    expect(error).toBeInstanceOf(Error);
    expect(kafka.client.commits).toEqual([]);
  });
});
