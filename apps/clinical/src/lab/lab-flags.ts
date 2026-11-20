import type { LabFlag, LabTest } from '../database/entities/lab.entities.js';

/**
 * The flag of a numeric result against the test's limits. Critical wins over high/low.
 * Limits are numeric columns (strings from pg): compared as numbers. A missing limit means
 * "no limit on that side".
 */
export function flagFor(
  test: Pick<LabTest, 'refLow' | 'refHigh' | 'criticalLow' | 'criticalHigh'>,
  value: number,
): LabFlag {
  const n = (v: string | null) => (v === null ? null : Number(v));
  const [refLow, refHigh, critLow, critHigh] = [
    n(test.refLow),
    n(test.refHigh),
    n(test.criticalLow),
    n(test.criticalHigh),
  ];
  if (critLow !== null && value < critLow) return 'critical_low';
  if (critHigh !== null && value > critHigh) return 'critical_high';
  if (refLow !== null && value < refLow) return 'low';
  if (refHigh !== null && value > refHigh) return 'high';
  return 'normal';
}

export const isCritical = (
  flag: LabFlag | null,
): flag is 'critical_low' | 'critical_high' =>
  flag === 'critical_low' || flag === 'critical_high';
