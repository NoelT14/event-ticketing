export const EVENTS_TOPIC = 'reservation-events';
export const DEAD_LETTER_TOPIC = 'reservation-events.dlq';

// Keyed by aggregate id: one reservation's events always share a partition, so they stay in order.
export const EVENTS_PARTITIONS = 3;

// A send gives up after this instead of librdkafka's five minutes.
export const DELIVERY_TIMEOUT_MS = 10_000;

export const CONSUMER_MAX_ATTEMPTS = 3;
export const CONSUMER_BACKOFF_MS = 500;
