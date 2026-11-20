/** Staff roles. Shared by identity (who has which role), the JWT claims and audit. */
export const STAFF_ROLES = [
  'doctor',
  'nurse',
  'lab_tech',
  'pharmacist',
  'receptionist',
  'admin',
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
