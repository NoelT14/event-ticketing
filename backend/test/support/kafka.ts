import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { randomUUID } from 'node:crypto';
import type { KafkaService } from '../../src/kafka/kafka.service.js';

// Every e2e test app gets topics and groups under its own `test-<uuid>.` namespace.
export const TEST_NAMESPACE_PREFIX = 'test-';

export interface Received {
  partition: number;
  message: KafkaJS.KafkaMessage;
}

export function header(message: KafkaJS.KafkaMessage, name: string): string {
  const value = message.headers?.[name];

  return Array.isArray(value) ? String(value[0]) : String(value);
}

// Reads a topic from its start in a fresh group until `done` is satisfied or time runs out.
export async function readTopic(
  kafka: KafkaService,
  topic: string,
  done: (received: Received[]) => boolean,
  timeoutMs = 20000,
): Promise<Received[]> {
  const received: Received[] = [];
  const consumer = kafka.consumer(`reader-${randomUUID()}`);

  await consumer.connect();

  try {
    await consumer.subscribe({ topics: [topic] });
    await consumer.run({
      eachMessage: ({ partition, message }) => {
        received.push({ partition, message });

        return Promise.resolve();
      },
    });

    const deadline = Date.now() + timeoutMs;

    while (!done(received) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return received;
  } finally {
    await consumer.disconnect();
  }
}
