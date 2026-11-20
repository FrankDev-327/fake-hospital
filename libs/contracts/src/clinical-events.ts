/**
 * Allergy events, published by the clinical service. The medication service keeps a local copy
 * to check prescriptions against (slice 4); if its copy is stale, prescribing is blocked.
 *
 * Full current state per allergy, keyed by allergyId (compacted topic, like identity.access).
 * Carries what the safety check needs (ATC code, severity, status), NOT the free-text substance
 * or reaction: those stay encrypted in the clinical database.
 */
export const ALLERGIES_TOPIC = 'clinical.allergies';
export const ALLERGY_CHANGED = 'allergy.changed';

export type AllergySeverity = 'mild' | 'moderate' | 'severe';
export type AllergyStatus = 'active' | 'inactive' | 'entered_in_error';

export interface AllergyChanged {
  allergyId: string;
  patientId: string;
  /** WHO ATC code or prefix (e.g. J01C = penicillins). null = free text only, can't be auto-checked. */
  atcCode: string | null;
  severity: AllergySeverity;
  status: AllergyStatus;
  version: number;
}

/**
 * Heartbeat on the allergies topic, written by clinical through its OUTBOX every 30 s.
 * Because it travels in order with the allergy events (one partition), receiving a heartbeat
 * written at time T means every allergy change committed before T was received too.
 * The medication service blocks prescribing when its last heartbeat is too old: its allergy
 * copy could be missing a change (clinical, Kafka or the consumer is down or behind).
 */
export const ALLERGY_FEED_HEARTBEAT = 'allergy_feed.heartbeat';
export const ALLERGY_FEED_HEARTBEAT_KEY = 'heartbeat';

/** Encounter (visit) state, for services that attach things to a visit (prescriptions). */
export const ENCOUNTERS_TOPIC = 'clinical.encounters';
export const ENCOUNTER_CHANGED = 'encounter.changed';

export interface EncounterChanged {
  encounterId: string;
  patientId: string;
  type: 'outpatient' | 'emergency' | 'inpatient';
  status: 'in_progress' | 'finished' | 'cancelled';
  version: number;
}

/**
 * A lab result outside the critical limits. The ordering doctor must be told quickly
 * (documents service emails them). Ids, test code and flag only: never the value, never a name.
 * Email isn't a safe channel for health data, so the email only says "open the app".
 */
export const LAB_TOPIC = 'clinical.lab';
export const LAB_RESULT_CRITICAL = 'lab_result.critical';

export interface LabResultCritical {
  labResultId: string;
  labOrderId: string;
  patientId: string;
  orderedBy: string;
  testCode: string;
  flag: 'critical_low' | 'critical_high';
}

/**
 * De-identified diagnosis facts for hospital statistics (reporting service): code, status and
 * date, NO patient id, no encounter id, no notes. The diagnosis id only lets reporting follow
 * revisions (replacesId) so a revised diagnosis isn't counted twice.
 */
export const DIAGNOSIS_STATS_TOPIC = 'clinical.diagnosis-stats';
export const DIAGNOSIS_RECORDED = 'diagnosis.recorded';

export interface DiagnosisRecorded {
  diagnosisId: string;
  replacesId: string | null;
  icd10Code: string;
  rank: 'primary' | 'secondary';
  status: 'provisional' | 'confirmed' | 'resolved' | 'entered_in_error';
  diagnosedAt: string;
}

/** A doctor acknowledged a critical result: stops the escalation in the documents service. */
export const LAB_RESULT_ACKNOWLEDGED = 'lab_result.acknowledged';

export interface LabResultAcknowledged {
  labResultId: string;
  acknowledgedBy: string;
}
