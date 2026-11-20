/**
 * Turns a name into the form stored in patients.search_name and used for searching:
 * lowercase, accents removed, single spaces. "Đurđa  Šimić-Kovač" -> "durda simic-kovac".
 * Done here and not with Postgres unaccent(): unaccent isn't immutable, so it can't be used in
 * an index or a generated column. Search text goes through the SAME function, so both sides match.
 */
export const searchName = (...parts: string[]): string =>
  parts
    .join(' ')
    .replace(/[đĐ]/g, 'd') // đ has no Unicode decomposition, NFD alone leaves it
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // combining marks: š -> s, č -> c, ć -> c, ž -> z
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Croatian OIB: 11 digits, the last one is a check digit (ISO 7064, MOD 11,10).
 * Catches almost every typo before it becomes a wrong record.
 */
export const isValidOib = (oib: string): boolean => {
  if (!/^\d{11}$/.test(oib)) return false;
  let a = 10;
  for (let i = 0; i < 10; i++) {
    a = (a + Number(oib[i])) % 10;
    if (a === 0) a = 10;
    a = (a * 2) % 11;
  }
  const check = (11 - a) % 10;
  return check === Number(oib[10]);
};

/** HZZO insurance number (MBO): 9 digits. */
export const isValidMbo = (mbo: string): boolean => /^\d{9}$/.test(mbo);

/** Emails are matched case-insensitively (inbound documents are matched by sender email). */
export const normalizeEmail = (email: string): string =>
  email.trim().toLowerCase();
