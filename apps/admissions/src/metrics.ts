import { counter } from '@hospital/metrics';

export const discharges = counter({
  name: 'discharge_saga_total',
  help: 'Discharge saga outcomes: discharged, refused (by clinical), timed_out, aborted',
  labelNames: ['outcome'] as const,
});

export const births = counter({
  name: 'birth_saga_total',
  help: 'Birth saga: registered, ready (every step done), failed, timed_out (a step)',
  labelNames: ['outcome'] as const,
});
