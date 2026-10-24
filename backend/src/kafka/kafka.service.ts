import confluent, { type KafkaJS } from '@confluentinc/kafka-javascript';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { kafkaConfig } from '../config/kafka.config.js';
import {
  DEAD_LETTER_TOPIC,
  DELIVERY_TIMEOUT_MS,
  EVENTS_PARTITIONS,
  EVENTS_TOPIC,
} from './kafka.constants.js';

@Injectable()
export class KafkaService implements OnModuleInit, OnApplicationShutdown {
  readonly eventsTopic: string;
  readonly deadLetterTopic: string;

  private readonly logger = new Logger(KafkaService.name);
  private readonly kafka: KafkaJS.Kafka;
  private readonly producer: KafkaJS.Producer;
  private connecting: Promise<void> | undefined;

  constructor(
    @Inject(kafkaConfig.KEY)
    private readonly config: ConfigType<typeof kafkaConfig>,
  ) {
    this.eventsTopic = `${config.namespace}${EVENTS_TOPIC}`;
    this.deadLetterTopic = `${config.namespace}${DEAD_LETTER_TOPIC}`;

    this.kafka = new confluent.KafkaJS.Kafka({
      kafkaJS: {
        brokers: config.brokers,
        clientId: config.clientId,
        logLevel: confluent.KafkaJS.logLevel.WARN,
      },
    });

    // Idempotent, acknowledged by every in-sync replica: a retried send cannot write twice.
    this.producer = this.kafka.producer({
      'message.timeout.ms': DELIVERY_TIMEOUT_MS,
      kafkaJS: { idempotent: true, acks: -1 },
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureTopics();
      await this.connectProducer();
    } catch (error) {
      // Kafka down must not stop the API booting: events wait in the outbox.
      this.logger.error(
        'Kafka unavailable at boot',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // After every onModuleDestroy, so consumers can still dead-letter their last message.
  async onApplicationShutdown(): Promise<void> {
    if (this.connecting !== undefined) {
      this.connecting = undefined;
      await this.producer.disconnect();
    }
  }

  async publish(topic: string, message: KafkaJS.Message): Promise<void> {
    await this.connectProducer();
    await this.producer.send({ topic, messages: [message] });
  }

  consumer(groupName: string): KafkaJS.Consumer {
    return this.kafka.consumer({
      kafkaJS: {
        groupId: `${this.config.namespace}${groupName}`,
        // A new group starts at the first message, so nothing published before it is missed.
        fromBeginning: true,
        // Committed by hand after each message: at-least-once.
        autoCommit: false,
      },
    });
  }

  private connectProducer(): Promise<void> {
    this.connecting ??= this.producer.connect().catch((error: unknown) => {
      this.connecting = undefined;
      throw error;
    });

    return this.connecting;
  }

  private async ensureTopics(): Promise<void> {
    const admin = this.kafka.admin();

    await admin.connect();

    try {
      // Resolves false when they already exist, so this runs on every boot.
      await admin.createTopics({
        topics: [
          {
            topic: this.eventsTopic,
            numPartitions: EVENTS_PARTITIONS,
            replicationFactor: 1,
          },
          {
            topic: this.deadLetterTopic,
            numPartitions: 1,
            replicationFactor: 1,
          },
        ],
      });
    } finally {
      await admin.disconnect();
    }
  }
}
