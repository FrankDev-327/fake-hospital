import { counter } from '@hospital/metrics';

/** Identity's own metrics (labels are codes only). */
export const logins = counter({
  name: 'logins_total',
  help: 'Login attempts by result',
  labelNames: ['result'] as const,
});
export const breakGlassUses = counter({
  name: 'break_glass_total',
  help: 'Break-the-glass emergency accesses taken',
});
