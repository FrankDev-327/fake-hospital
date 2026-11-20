import type { StaffRole } from './roles.js';

/**
 * Staff state, published by identity, for services that need to reach staff (documents emails
 * doctors). Full current state keyed by staffId, compacted topic.
 * The work email is an employee contact, not patient data; still nothing else is sent
 * (no names, no license numbers).
 */
export const STAFF_TOPIC = 'identity.staff';
export const STAFF_CHANGED = 'staff.changed';

export interface StaffChanged {
  staffId: string;
  role: StaffRole;
  email: string;
  /** Doctors only: patients send documents to docs+<inboxCode>@... (email intake). */
  inboxCode: string | null;
  isActive: boolean;
  version: number;
}
