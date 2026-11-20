import type { StaffRole } from './roles.js';

/** Every service publishes its audit records here; the audit service stores them. */
export const AUDIT_TOPIC = 'audit.events';
export const AUDIT_EVENT_TYPE = 'audit.recorded';

/**
 * One audit record. No personal data in metadata (no names, OIB, emails, search text):
 * ids only. patientId answers "who looked at my data".
 */
export interface AuditRecord {
  actorId: string | null;
  actorRole: StaffRole | null;
  /** read, create, update, sign, login_succeeded, login_failed, ... */
  action: string;
  entityType: string | null;
  entityId: string | null;
  patientId: string | null;
  ip: string | null;
  userAgent: string | null;
  reason: string | null;
  metadata: Record<string, unknown> | null;
}
