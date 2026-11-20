import { counter } from '@hospital/metrics';

/** Medication's own metrics (labels are codes only). */
export const prescribingChecks = counter({
  name: 'prescribing_check_issues_total',
  help: 'Issues found by the prescribing safety checks',
  labelNames: ['code', 'kind'] as const, // kind: blocking | warning
});
export const prescribingOutcomes = counter({
  name: 'prescribing_outcomes_total',
  help: 'Prescribing attempts: prescribed, blocked, overridden, needs_acknowledgement',
  labelNames: ['outcome'] as const,
});
export const doses = counter({
  name: 'doses_recorded_total',
  help: 'Doses recorded (given, skipped, refused) and too-soon refusals',
  labelNames: ['status'] as const,
});
