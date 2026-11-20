/**
 * What goes on Kafka, for every event of every service.
 *
 * - id: the outbox row id (UUIDv7). Consumers use it to ignore duplicates: delivery is
 *   at least once, so the same event can arrive twice.
 * - type: "<thing>.<what happened>", e.g. "assignment.started". Past tense, a fact.
 * - payload: ids and the minimum needed. Never names, OIB or other personal data:
 *   consumers that need them ask the owner service.
 */
export interface EventEnvelope<T = Record<string, unknown>> {
  id: string;
  type: string;
  source: string;
  occurredAt: string;
  requestId: string | null;
  payload: T;
}

/** Topic per owner + thing: "identity.assignment". The message key orders events per entity. */
export interface NewEvent<T = Record<string, unknown>> {
  topic: string;
  /** Usually the entity id. Events with the same key stay in order. */
  key: string;
  type: string;
  payload: T;
  requestId?: string | null;
}
