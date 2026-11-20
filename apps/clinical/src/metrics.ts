import { counter } from '@hospital/metrics';

export const criticalResults = counter({
  name: 'critical_lab_results_total',
  help: 'Critical lab results entered (internal orders)',
  labelNames: ['flag'] as const,
});
