import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';
import type {
  CounterConfiguration,
  GaugeConfiguration,
  HistogramConfiguration,
} from 'prom-client';

/**
 * One metrics registry per process, shared by the app and the libs (events, access...).
 * Every metric gets the label service=<SERVICE_NAME> through default labels.
 *
 * Rule: labels are low-cardinality codes (route templates, status codes, result codes),
 * NEVER ids, names or anything about a patient.
 */
export const registry = new Registry();
let started = false;

export function startMetrics(service: string) {
  if (started) return;
  started = true;
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry }); // CPU, memory, event loop lag, GC
}

/** Request rate, errors and latency (RED) all come from this histogram (_count, _bucket). */
export const httpRequestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

const created = new Map<string, Counter | Histogram | Gauge>();

/** Get-or-create, so any module can declare the metric it increments in one line. */
export function counter<L extends string>(
  config: Omit<CounterConfiguration<L>, 'registers'>,
): Counter<L> {
  const existing = created.get(config.name);
  if (existing) return existing as Counter<L>;
  const metric = new Counter<L>({ ...config, registers: [registry] });
  created.set(config.name, metric);
  return metric;
}

export function histogram<L extends string>(
  config: Omit<HistogramConfiguration<L>, 'registers'>,
): Histogram<L> {
  const existing = created.get(config.name);
  if (existing) return existing as Histogram<L>;
  const metric = new Histogram<L>({ ...config, registers: [registry] });
  created.set(config.name, metric);
  return metric;
}

/** Gauges usually read their value at scrape time (collect), e.g. a COUNT(*) from the DB. */
export function gauge<L extends string>(
  config: Omit<GaugeConfiguration<L>, 'registers'>,
): Gauge<L> {
  const existing = created.get(config.name);
  if (existing) return existing as Gauge<L>;
  const metric = new Gauge<L>({ ...config, registers: [registry] });
  created.set(config.name, metric);
  return metric;
}
