import { counter } from '@hospital/metrics';

export const discharges = counter({
  name: 'discharge_saga_total',
  help: 'Discharge saga outcomes: discharged, refused (by clinical), timed_out, aborted',
  labelNames: ['outcome'] as const,
});
