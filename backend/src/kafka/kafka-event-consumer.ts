import type { KafkaJS } from '@confluentinc/kafka-javascript';
import {
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  type EventEnvelope,
  parseEnvelope,
  PoisonMessageError,
} from './event-envelope.js';
import {
  CONSUMER_BACKOFF_MS,
  CONSUMER_MAX_ATTEMPTS,
} from './kafka.constants.js';
import type { KafkaService } from './kafka.service.js';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// One subclass is one consumer group: it reads every event and handles the ones it wants.
export abstract class KafkaEventConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  protected abstract readonly groupName: string;
  protected readonly logger = new Logger(this.constructor.name);
  private consumer: KafkaJS.Consumer | undefined;

  constructor(protected readonly kafka: KafkaService) {}

  // Throw PoisonMessageError for what no retry can fix; anything else is retried.
  abstract handle(envelope: EventEnvelope): Promise<void>;

  async onApplicationBootstrap(): Promise<void> {
    const consumer = this.kafka.consumer(this.groupName);

    try {
      await consumer.connect();
      await consumer.subscribe({ topics: [this.kafka.eventsTopic] });
      await consumer.run({
        eachMessage: (payload) => this.process(consumer, payload),
      });
      this.consumer = consumer;
    } catch (error) {
      // As with Redis, Kafka down must not stop the API; this group waits for a restart.
      this.logger.error(
        `${this.groupName} could not start`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // Lets the message in hand finish and commit before the process exits.
  async onModuleDestroy(): Promise<void> {
    await this.consumer?.disconnect();
  }

  // Never throws for a bad message: an exception here makes the client redeliver it forever.
  private async process(
    consumer: KafkaJS.Consumer,
    { topic, partition, message }: KafkaJS.EachMessagePayload,
  ): Promise<void> {
    try {
      await this.handleWithRetries(parseEnvelope(message.value));
    } catch (error: unknown) {
      await this.deadLetter(topic, partition, message, error);
    }

    // After handling or dead-lettering, never before: at-least-once.
    await consumer.commitOffsets([
      { topic, partition, offset: (BigInt(message.offset) + 1n).toString() },
    ]);
  }

  // Retries in place, so the partition behind this message waits and keeps its order.
  private async handleWithRetries(envelope: EventEnvelope): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.handle(envelope);
        return;
      } catch (error: unknown) {
        if (
          error instanceof PoisonMessageError ||
          attempt >= CONSUMER_MAX_ATTEMPTS
        ) {
          throw error;
        }

        this.logger.warn(
          `${this.groupName} attempt ${String(attempt)} failed for ${envelope.eventId}: ${describe(error)}`,
        );
        await sleep(CONSUMER_BACKOFF_MS * 2 ** (attempt - 1));
      }
    }
  }

  private async deadLetter(
    topic: string,
    partition: number,
    message: KafkaJS.KafkaMessage,
    error: unknown,
  ): Promise<void> {
    this.logger.error(
      `${this.groupName} dead-lettered ${topic}/${String(partition)}@${message.offset}: ${describe(error)}`,
    );

    // The original bytes, untouched, plus where they came from and why they failed.
    await this.kafka.publish(this.kafka.deadLetterTopic, {
      key: message.key,
      value: message.value,
      headers: {
        'x-original-topic': topic,
        'x-original-partition': String(partition),
        'x-original-offset': message.offset,
        'x-consumer-group': this.groupName,
        'x-error': describe(error),
      },
    });
  }
}
