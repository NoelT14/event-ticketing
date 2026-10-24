import confluent from '@confluentinc/kafka-javascript';
import { TEST_NAMESPACE_PREFIX } from './support/kafka.js';

// Deletes the topics every test app created under its own namespace, once all suites are done.
export async function teardown(): Promise<void> {
  process.loadEnvFile('../.env');

  const brokers = String(process.env.KAFKA_BROKERS)
    .split(',')
    .map((broker) => broker.trim());
  const admin = new confluent.KafkaJS.Kafka({
    kafkaJS: { brokers, logLevel: confluent.KafkaJS.logLevel.WARN },
  }).admin();

  await admin.connect();

  try {
    const topics = (await admin.listTopics()).filter((topic) =>
      topic.startsWith(TEST_NAMESPACE_PREFIX),
    );

    if (topics.length > 0) {
      await admin.deleteTopics({ topics });
    }
  } finally {
    await admin.disconnect();
  }
}
