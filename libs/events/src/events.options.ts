export const EVENTS_OPTIONS = Symbol('EVENTS_OPTIONS');

export interface EventsOptions {
  /** Kafka client id, consumer group and the "source" of published events. */
  serviceName: string;
  /** Run the outbox relay (services that publish). */
  publish?: boolean;
  /** Run the consumer (services that subscribe). */
  consume?: boolean;
  /** Also a BroadcastConsumer: every copy gets every event (live push to screens). */
  broadcast?: boolean;
  /**
   * Topics this service owns, created on first connect if missing (an existing topic is left
   * as it is). Topics nobody declares are auto-created with Kafka's defaults (7 day retention).
   */
  topics?: TopicSpec[];
}

export interface TopicSpec {
  name: string;
  partitions?: number;
  /**
   * Keep the latest event per key forever (cleanup.policy=compact, no time limit). For
   * "current state" topics that new consumers must be able to rebuild from, like access.
   */
  compacted?: boolean;
}
