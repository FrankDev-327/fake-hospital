/**
 * Finds lab values in OCR text with simple rules: a known test name (Croatian or English) on a
 * line, then the first number after it, then a unit if one follows. Deliberately simple:
 * every finding is reviewed by a doctor before it means anything (no auto-import).
 *
 * Names are matched on a normalized line (lowercase, no accents) and as whole words, longest
 * first, so "HbA1c" is not read as "Hb".
 */
interface CatalogEntry {
  code: string; // LOINC, same as clinical's lab_tests
  names: string[];
}

const CATALOG: CatalogEntry[] = [
  {
    code: '4548-4',
    names: ['hba1c', 'glikirani hemoglobin', 'glycated hemoglobin'],
  },
  { code: '718-7', names: ['hemoglobin', 'haemoglobin', 'hgb', 'hb'] },
  {
    code: '6690-2',
    names: ['leukociti', 'leukocytes', 'leukocyti', 'wbc', 'l'],
  },
  { code: '777-3', names: ['trombociti', 'platelets', 'plt'] },
  { code: '2951-2', names: ['natrij', 'sodium', 'na'] },
  { code: '2823-3', names: ['kalij', 'potassium', 'k'] },
  { code: '2160-0', names: ['kreatinin', 'creatinine'] },
  { code: '3094-0', names: ['ureja', 'urea'] },
  { code: '2345-7', names: ['glukoza', 'glucose', 'guk'] },
  {
    code: '1988-5',
    names: ['c-reaktivni protein', 'c-reactive protein', 'crp'],
  },
  { code: '6301-6', names: ['pv-inr', 'inr'] },
  { code: '1742-6', names: ['alt', 'alanin aminotransferaza'] },
  { code: '2524-7', names: ['laktat', 'lactate'] },
  { code: '10839-9', names: ['troponin i', 'troponin'] },
];

/** Single-letter abbreviations (k, l) are too easy to hit by accident: only at the line start. */
const LINE_START_ONLY = new Set(['k', 'l', 'na']);

const UNITS = [
  'mmol/l',
  'umol/l',
  'µmol/l',
  'g/l',
  'g/dl',
  'mg/l',
  'mg/dl',
  'u/l',
  'ng/l',
  '10^9/l',
  'x10^9/l',
  '%',
  'ratio',
];

export interface Finding {
  testCode: string;
  value: number;
  unitSeen: string | null;
  sourceLine: string;
}

const normalize = (s: string) =>
  s.replace(/[đĐ]/g, 'd').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseFindings(text: string): Finding[] {
  const found = new Map<string, Finding>(); // first occurrence per test
  for (const rawLine of text.split(/\r?\n/)) {
    const line = normalize(rawLine).trim();
    if (!line) continue;
    for (const entry of CATALOG) {
      if (found.has(entry.code)) continue;
      const names = [...entry.names].sort((a, b) => b.length - a.length);
      for (const name of names) {
        const pattern = LINE_START_ONLY.has(name)
          ? new RegExp(`^${escape(name)}(?![a-z0-9])`)
          : new RegExp(`(?<![a-z0-9])${escape(name)}(?![a-z0-9])`);
        const hit = pattern.exec(line);
        if (!hit) continue;
        // parentheses after the name hold codes "(2823-3)" or ranges "(120 - 160)", not the value
        const after = line
          .slice(hit.index + hit[0].length)
          .replace(/\([^)]*\)/g, ' ');
        // first number after the name: "6,8" (Croatian decimal comma) or "6.8"; never a code
        // like "2823-3"
        const num = /(?<![a-z0-9-])(\d{1,6}(?:[.,]\d{1,4})?)(?![\d]|-\d)/.exec(
          after,
        );
        if (!num) break;
        const value = Number(num[1].replace(',', '.'));
        if (!Number.isFinite(value)) break;
        const rest = after.slice(num.index + num[0].length).trim();
        const unit = UNITS.find((u) => rest.startsWith(u)) ?? null;
        found.set(entry.code, {
          testCode: entry.code,
          value,
          unitSeen: unit,
          sourceLine: rawLine.trim().slice(0, 300),
        });
        break;
      }
    }
  }
  return [...found.values()];
}
