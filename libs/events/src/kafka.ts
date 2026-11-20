import { Kafka, logLevel } from 'kafkajs';

/** Injection token for the Kafka client. */
export const KAFKA = Symbol('KAFKA');

export const createKafka = (clientId: string) =>
  new Kafka({
    clientId,
    brokers: (process.env.KAFKA_BROKERS ?? 'localhost:9092').split(','),
    logLevel: logLevel.WARN,
    // kafkajs keeps retrying inside; our own loops add the long-term retry.
    retry: { initialRetryTime: 300, retries: 5 },
  });
