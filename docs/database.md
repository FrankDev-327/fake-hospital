# fake-hospital: database

PostgreSQL 18, one database per hospital install. This is the target schema; tables get created slice by slice (see `plan.md` section 7), each with a TypeORM migration.

## Conventions

- **Primary keys**: `uuid` with `default uuidv7()` (Postgres 18, time ordered so indexes stay tight). Exceptions: catalog tables keyed by their standard code (`icd10_codes.code`, `lab_tests.code`) and `audit_events` (`bigint` identity).
- **Times**: `timestamptz` only, stored in UTC. Every table has `created_at`; mutable tables also `updated_at` and `version int` (optimistic locking, TypeORM `@VersionColumn`).
- **Names**: snake_case tables (plural) and columns, FK columns `<thing>_id`.
- **Enums**: `text` + a named `CHECK (col IN (...))`, so bad values are rejected by the DB. Not Postgres enum types: those can't drop or rename values without recreating the type, while a CHECK is replaced in one migration. (The type names in the diagrams, like `staff_role`, are the allowed lists, not DB types.)
- **Encrypted fields**: KMS envelope. Each row that holds sensitive data has `dek_enc bytea` (its data key, encrypted by KMS) and `<field>_enc bytea` columns (AES-256-GCM, row id as AAD). Lookups use a blind index `<field>_hash bytea` (HMAC of the normalized value). Plain text never touches the DB.
- **Clinical rows are never deleted or edited after signing**: status `entered_in_error` + a `replaces_id` / `amends_id` link to the corrected row. Enforced with a trigger, not only in code.
- **FKs are indexed**, every FK gets its own index (Postgres doesn't do it automatically).
- **Role-safe FKs**: a `doctor_id` must point at a staff row that really is a doctor. Done with a composite FK `(doctor_id, doctor_role) → staff(id, role)` where `doctor_role` is a constant column with `CHECK (doctor_role = 'doctor')`. Same for nurses. So "a nurse assigned as a doctor" is impossible at DB level.

## Migrations

QueryRunner API (`createTable`, `addColumn`, `createIndex`, `createForeignKey`, `createCheckConstraint`, `Table` / `TableColumn` / `TableIndex` / `TableForeignKey` / `TableCheck`). Partial unique indexes use `TableIndex({ where: ... })`.

Raw SQL only where the API can't express it, each one called out in the migration:

| What | Why raw |
|---|---|
| `audit_events` partitioned by month (`PARTITION BY RANGE (occurred_at)`) + partitions | TypeORM API has no partitioning |
| Append-only trigger on `audit_events` | triggers |
| "No update after signed" trigger on `clinical_notes`, `diagnoses`, `lab_results` | triggers |
| Appointment overlap `EXCLUDE USING gist` (if we go beyond fixed slots) | exclusion constraints |

## 1. Staff and access

```mermaid
erDiagram
    departments ||--o{ staff : employs
    staff ||--o{ refresh_tokens : has
    staff ||--o{ doctor_nurse : "doctor_id"
    staff ||--o{ doctor_nurse : "nurse_id"
    staff ||--o{ doctor_patient : "doctor_id"
    patients ||--o{ doctor_patient : "patient_id"
    staff ||--o{ break_glass_access : "doctor_id"
    patients ||--o{ break_glass_access : "patient_id"

    departments {
        uuid id PK
        text code UK
        text name UK
        timestamptz created_at
    }
    staff {
        uuid id PK "UNIQUE (id, role) for role-safe FKs"
        uuid department_id FK "nullable for admins"
        staff_role role "doctor|nurse|lab_tech|pharmacist|receptionist|admin"
        text first_name
        text last_name
        text email UK "CHECK email = lower(email)"
        text password_hash "argon2id"
        text license_number UK "required for doctor/nurse (CHECK)"
        text inbox_code UK "doctors only, for docs+CODE@ email address"
        boolean is_active
        timestamptz last_login_at
        timestamptz created_at
        timestamptz updated_at
        int version
    }
    refresh_tokens {
        uuid id PK
        uuid staff_id FK
        bytea token_hash UK "sha256, never the token"
        timestamptz expires_at
        timestamptz revoked_at
        timestamptz created_at
    }
    doctor_nurse {
        uuid id PK
        uuid doctor_id FK "(doctor_id, doctor_role) -> staff(id, role)"
        staff_role doctor_role "CHECK = doctor"
        uuid nurse_id FK "(nurse_id, nurse_role) -> staff(id, role)"
        staff_role nurse_role "CHECK = nurse"
        timestamptz starts_at
        timestamptz ends_at "null = active"
        uuid assigned_by FK
        timestamptz created_at
    }
    doctor_patient {
        uuid id PK
        uuid patient_id FK
        uuid doctor_id FK "(doctor_id, doctor_role) -> staff(id, role)"
        staff_role doctor_role "CHECK = doctor"
        assignment_kind kind "primary|shared"
        text reason
        timestamptz starts_at
        timestamptz ends_at "null = active, shared must have one"
        uuid assigned_by FK
        timestamptz created_at
    }
    break_glass_access {
        uuid id PK
        uuid doctor_id FK
        uuid patient_id FK
        text reason
        timestamptz granted_at
        timestamptz expires_at
        uuid reviewed_by FK
        timestamptz reviewed_at
    }
```

Key constraints:
- `doctor_nurse`: partial unique `(doctor_id, nurse_id) WHERE ends_at IS NULL`, so no duplicate active assignment.
- `doctor_patient`: partial unique `(patient_id) WHERE kind = 'primary' AND ends_at IS NULL`, so exactly one active main doctor per patient. Index `(doctor_id) WHERE ends_at IS NULL` for "my patients".
- `CHECK (ends_at IS NULL OR ends_at > starts_at)` on all assignment tables.

The access check every patient endpoint uses: patient visible if an active `doctor_patient` row exists for the doctor (or for a doctor the nurse has an active `doctor_nurse` row with), or an unexpired `break_glass_access` row.

## 2. Patients

```mermaid
erDiagram
    patients ||--o{ patient_contacts : has
    patients ||--o{ allergies : has
    patients ||--o{ consents : gives

    patients {
        uuid id PK
        bigint mrn UK "identity ALWAYS: hospital record number, human readable"
        bytea dek_enc
        text first_name "plain text, decided 2026-11-19"
        text last_name "plain text"
        text search_name "lower + unaccented full name, GIN gin_trgm_ops"
        bytea date_of_birth_enc
        sex sex "female|male|other|unknown"
        bytea oib_enc
        bytea oib_hash UK
        bytea mbo_enc "HZZO insurance number"
        bytea mbo_hash UK "nullable"
        bytea email_enc
        bytea email_hash "index, used to match inbound emails"
        bytea phone_enc
        bytea address_enc
        blood_type blood_type "nullable"
        timestamptz deceased_at
        uuid created_by FK
        timestamptz created_at
        timestamptz updated_at
        int version
    }
    patient_contacts {
        uuid id PK
        uuid patient_id FK
        text relationship
        bytea name_enc "encrypted with the PATIENT's key"
        bytea phone_enc
        uuid created_by
        timestamptz created_at
    }
    allergies {
        uuid id PK
        uuid patient_id FK
        text substance
        text atc_code "nullable, to match drugs"
        text reaction
        allergy_severity severity "mild|moderate|severe"
        record_status status "active|inactive|entered_in_error"
        uuid recorded_by FK
        timestamptz recorded_at
        int version
    }
    consents {
        uuid id PK
        uuid patient_id FK
        consent_type type "data_processing|email_documents|no_visitor_disclosure"
        timestamptz granted_at
        timestamptz revoked_at
        uuid document_id FK "signed form, nullable"
        uuid recorded_by FK
    }
```

Note (decided 2026-11-19): patient **names are plain text** so reception can do fast fuzzy search with **pg_trgm**. Everything else personal (OIB, MBO, date of birth, contacts, address) stays encrypted. `search_name` is filled by the app on write (`lower`, accents removed: "Šimić" becomes "simic"), because `unaccent()` isn't immutable and can't go in a generated column or index directly. Index: `CREATE INDEX ... USING gin (search_name gin_trgm_ops)` plus `CREATE EXTENSION pg_trgm`, both raw SQL in the migration (the QueryRunner API can't set an operator class). Search needs at least 3 characters, filters with `%` and orders by `similarity()` with `LIMIT 20`. OIB/MBO stay exact blind index lookups. Search results show only what reception may see (no clinical data), and every search is audited.

### As built in the patients service (2026-11-19)

- Own database (`patients-db`), not the shared Postgres. **Primary + 2 synchronous replicas** (2026-11-20): a COMMIT returns only after at least one replica has flushed it to disk (`synchronous_standby_names = 'ANY 1 (patients_replica_1, patients_replica_2)'`, `synchronous_commit = on`), so a committed patient write survives losing the primary. Reads that can be a few ms old (search, lists) go to the replicas; reads right after a write go to the primary. See docs/microservices.md "Synchronous replication for patient data".

```mermaid
flowchart LR
  SVC[patients service<br/>2 copies] -->|writes + read-your-own-writes| P[(patients-db<br/>primary)]
  SVC -->|search, lists| R1[(patients_replica_1)]
  SVC -->|search, lists| R2[(patients_replica_2)]
  P ==>|WAL stream, sync| R1
  P ==>|WAL stream, sync| R2
  R1 -.->|flushed to disk| P
  R2 -.->|flushed to disk| P
```

- `patient_contacts` has no key of its own: it's encrypted with the patient's DEK (one KMS unwrap per patient covers the whole record).
- `consents`: partial unique `(patient_id, type) WHERE revoked_at IS NULL`; revoking sets `revoked_at`, rows are never deleted.
- Also in this database: `outbox_events`, `processed_events`, and the local access copy `access_doctor_patient` / `access_doctor_nurse` (filled from identity's `identity.access` events, see docs/microservices.md option A).
- Identity keeps `known_patients (patient_id, mrn, registered_at)` from `patient.registered` events, ids only, to reject assignments to patient ids that don't exist.
- Encryption: one KMS key per service (`alias/fake-hospital-<service>`); the blind index root key is a KMS data key stored wrapped, unwrapped once at startup, one HMAC subkey per field.

## 3. Encounters and clinical records

```mermaid
erDiagram
    patients ||--o{ encounters : has
    encounters ||--o{ diagnoses : records
    encounters ||--o{ clinical_notes : records
    icd10_codes ||--o{ diagnoses : "code"
    diagnoses ||--o| diagnoses : replaces
    clinical_notes ||--o| clinical_notes : amends

    encounters {
        uuid id PK
        uuid patient_id FK
        uuid doctor_id FK "attending, role-safe FK"
        uuid department_id FK
        encounter_type type "outpatient|emergency|inpatient"
        encounter_status status "planned|in_progress|finished|cancelled"
        bytea dek_enc
        bytea reason_enc
        timestamptz started_at
        timestamptz ended_at "CHECK >= started_at"
        timestamptz created_at
        int version
    }
    icd10_codes {
        text code PK "MKB-10, seeded"
        text title
        text chapter
    }
    diagnoses {
        uuid id PK
        uuid encounter_id FK
        uuid patient_id FK "denormalized for patient history"
        text icd10_code FK
        diagnosis_rank rank "primary|secondary"
        diagnosis_status status "provisional|confirmed|resolved|entered_in_error"
        bytea dek_enc
        bytea note_enc
        uuid replaces_id FK "nullable, self"
        uuid diagnosed_by FK
        timestamptz diagnosed_at
    }
    clinical_notes {
        uuid id PK
        uuid encounter_id FK
        uuid patient_id FK
        uuid author_id FK
        note_type type "soap|nursing|procedure|discharge"
        note_status status "draft|signed|amended|entered_in_error"
        bytea dek_enc
        bytea body_enc
        uuid amends_id FK "nullable, self"
        text amend_reason "required when amends_id set (CHECK)"
        timestamptz signed_at "required when signed (CHECK)"
        timestamptz created_at
        timestamptz updated_at
        int version
    }
```

### As built in the clinical service (2026-11-19)

- Own database `clinical` (shared Postgres server, own user). Also holds `allergies` (moved here from slice 2, see docs/microservices.md), `outbox_events`, `processed_events` and the access copy tables.
- **One key per patient**, not per row: `patient_keys (patient_id PK, dek_enc)`, created on the patient's first clinical write. A chart with 50 notes is one KMS unwrap (cold cache), and deleting that row makes all of the patient's clinical text unreadable (crypto-shredding). So rows have no `dek_enc` column.
- Ids of `encounters`, `clinical_notes`, `diagnoses`, `allergies` are made by the app (uuidv7) before the insert, because every ciphertext is bound to `<field>:<row id>` (AAD): a body copied onto another note fails to decrypt.
- `encounters.status` is `in_progress|finished|cancelled` (no `planned`: that's appointments, slice 9); CHECK `(status = 'in_progress') = (ended_at IS NULL)`.
- `clinical_notes`: extra `error_reason` (required for `entered_in_error`); trigger `protect_signed_note()`: drafts can be edited/deleted, after signing only `signed -> amended | entered_in_error`; `UNIQUE (amends_id)` partial: one amendment per note.
- `diagnoses`: append-only (trigger `reject_append_only_change()`); a change is a new row with `replaces_id`, `UNIQUE (replaces_id)` partial; current = not replaced and not `entered_in_error`. `diagnosed_at` is the row's creation time.
- `allergies`: `substance_enc`, `reaction_enc` encrypted; `atc_code` plain with a CHECK on the ATC format (published in `allergy.changed` for the prescribing check); version for optimistic locking.
- `icd10_codes`: starter set of 33 common codes in the migration; the full MKB-10 list is a separate import.

## 4. Medications, vitals, lab

```mermaid
erDiagram
    medications ||--o{ prescriptions : "of drug"
    encounters ||--o{ prescriptions : orders
    prescriptions ||--o{ medication_administrations : "doses"
    encounters ||--o{ observations : records
    encounters ||--o{ lab_orders : orders
    lab_orders ||--o{ lab_order_tests : requests
    lab_tests ||--o{ lab_order_tests : "test"
    lab_orders ||--o{ lab_results : produces
    lab_tests ||--o{ lab_results : "test"

    medications {
        uuid id PK
        text name
        text active_ingredient
        text atc_code "index, matched against allergies"
        text form "tablet, syrup, injection"
        text strength "500 mg"
        boolean is_active
    }
    prescriptions {
        uuid id PK
        uuid encounter_id FK
        uuid patient_id FK
        uuid medication_id FK
        uuid prescribed_by FK "role-safe FK, doctor"
        numeric dose_amount "CHECK > 0"
        text dose_unit
        med_route route "oral|iv|im|sc|topical|inhaled"
        int interval_hours "every N hours, null if as_needed"
        boolean as_needed
        text instructions
        timestamptz starts_at
        timestamptz ends_at
        prescription_status status "active|stopped|completed|entered_in_error"
        text allergy_override_reason "set when doctor overrides allergy block"
        uuid stopped_by FK
        timestamptz stopped_at
        text stop_reason
        timestamptz created_at
        int version
    }
    medication_administrations {
        uuid id PK
        uuid prescription_id FK
        uuid patient_id FK
        uuid administered_by FK
        administration_status status "given|skipped|refused"
        numeric dose_amount
        text dose_unit
        timestamptz scheduled_for
        timestamptz administered_at
        text note
        uuid idempotency_key UK "double tap on tablet = one dose"
        timestamptz created_at
    }
    observations {
        uuid id PK
        uuid encounter_id FK
        uuid patient_id FK
        observation_type type "bp|pulse|temperature|spo2|weight|height|pain|glucose"
        numeric value
        numeric value2 "diastolic for bp"
        text unit
        record_status status "active|entered_in_error"
        uuid recorded_by FK
        timestamptz recorded_at
    }
    lab_tests {
        text code PK "LOINC, seeded"
        text name
        text unit
        numeric ref_low
        numeric ref_high
        numeric critical_low
        numeric critical_high
    }
    lab_orders {
        uuid id PK
        uuid encounter_id FK
        uuid patient_id FK
        uuid ordered_by FK
        lab_priority priority "routine|urgent"
        lab_order_status status "ordered|collected|resulted|cancelled"
        timestamptz ordered_at
        int version
    }
    lab_order_tests {
        uuid lab_order_id PK, FK
        text test_code PK, FK
    }
    lab_results {
        uuid id PK
        uuid lab_order_id FK
        text test_code FK
        numeric value
        text value_text "for non numeric results"
        text unit
        lab_flag flag "normal|low|high|critical_low|critical_high"
        lab_result_status status "final|corrected|entered_in_error"
        uuid corrects_id FK "nullable, self"
        uuid resulted_by FK
        timestamptz resulted_at
    }
```

Indexes worth naming: `observations (patient_id, type, recorded_at)` for vitals charts, `prescriptions (patient_id) WHERE status = 'active'` for the allergy/duplicate check, `medication_administrations (prescription_id, administered_at)`.

### As built in the medication service (2026-11-19)

- Own database `medication` (shared Postgres server, own user), KMS key `alias/fake-hospital-medication`, per-patient keys in `patient_keys` (same `ChartKeys` as clinical, now in `@hospital/crypto`).
- `medications`: starter catalog of 30 drugs with real WHO ATC codes (full level 5); the national list (HALMED) is an import.
- `prescriptions`: no `completed` status (an active prescription past `ends_at` is simply over); `override_reason` set only when a blocking check was overridden; `stop_reason` holds the reason for `stopped` and for `entered_in_error`. Trigger `protect_prescription()`: the order (drug, dose, route, schedule, times, prescriber) never changes, only `active -> stopped | entered_in_error`. `dose_amount` is `numeric(10,3)`, read as a string (no float rounding).
- `medication_administrations`: append-only (trigger); `UNIQUE (idempotency_key)`; CHECKs: given has dose + unit, skipped/refused have a (encrypted) note.
- Local copies from clinical's events: `allergy_copy` (ATC code, severity, status, version: no free text), `encounter_copy` (status, version), `feed_state` (`allergies` = time of the last heartbeat).
- Prescribing checks (in the prescribing transaction, on the local copies): BLOCKING = active allergy whose ATC code is a prefix of the drug's, or allergy feed heartbeat older than 120 s (or never received); WARNINGS = same ATC code already active (duplicate therapy), active allergies without ATC code (manual check). Blocking needs `overrideReason` (audited as `prescribing_override`), warnings need `acknowledgeWarnings`.

## 5. Admissions and appointments

```mermaid
erDiagram
    departments ||--o{ wards : has
    wards ||--o{ beds : has
    encounters ||--o| admissions : "inpatient stay"
    admissions ||--o{ bed_assignments : "bed history"
    beds ||--o{ bed_assignments : occupied
    patients ||--o{ appointments : books
    staff ||--o{ appointments : "doctor"

    wards {
        uuid id PK
        uuid department_id FK
        text name
    }
    beds {
        uuid id PK
        uuid ward_id FK
        text label "UNIQUE (ward_id, label)"
        boolean is_active
    }
    admissions {
        uuid id PK
        uuid encounter_id FK, UK
        uuid patient_id FK
        uuid admitted_by FK
        timestamptz admitted_at
        uuid discharged_by FK
        timestamptz discharged_at
        int version
    }
    bed_assignments {
        uuid id PK
        uuid admission_id FK
        uuid bed_id FK
        timestamptz from_at
        timestamptz to_at "null = currently in this bed"
    }
    appointments {
        uuid id PK
        uuid patient_id FK
        uuid doctor_id FK "role-safe FK"
        timestamptz starts_at
        timestamptz ends_at
        appointment_status status "booked|cancelled|completed|no_show"
        uuid created_by FK
        timestamptz created_at
        int version
    }
```

- `bed_assignments`: partial unique `(bed_id) WHERE to_at IS NULL` (one patient per bed) and `(admission_id) WHERE to_at IS NULL` (one bed per patient). Transfer = close one row + open another in one transaction.
- `appointments`: partial unique `(doctor_id, starts_at) WHERE status = 'booked'` with fixed slots. Free length slots would need the raw `EXCLUDE` constraint.

## 6. Documents, email intake and OCR

```mermaid
erDiagram
    patients ||--o{ documents : has
    encounters ||--o{ documents : "optional"
    inbound_emails ||--o{ documents : "attachments"
    documents ||--o| document_extractions : "OCR"
    document_extractions ||--o{ extraction_findings : proposes
    staff ||--o{ inbound_emails : "matched doctor"
    patients ||--o{ inbound_emails : "matched patient"

    documents {
        uuid id PK
        uuid patient_id FK "nullable until matched"
        uuid encounter_id FK
        uuid inbound_email_id FK
        document_source source "upload|email|generated"
        document_kind kind "lab_report|imaging_report|referral|discharge_letter|prescription|consent|other"
        text s3_key UK "object encrypted with KMS"
        text content_type "pdf|jpeg|png only"
        bigint size_bytes
        bytea sha256
        document_status status "pending|ready|rejected"
        text verification_code UK "printed PDFs, QR"
        uuid uploaded_by FK "staff, null for email"
        timestamptz created_at
    }
    inbound_emails {
        uuid id PK
        text provider "sendgrid"
        text provider_message_id UK "Message-ID header, dedupe retries"
        bytea dek_enc
        bytea from_enc
        bytea from_hash "matched against patients.email_hash"
        text to_address "docs+INBOXCODE@..."
        bytea subject_enc
        bytea body_enc
        text spf_result
        text dkim_result
        uuid matched_patient_id FK
        uuid matched_doctor_id FK
        match_method match_method "sender_email|manual"
        inbound_status status "received|matched|needs_review|rejected"
        text rejection_reason
        timestamptz received_at
    }
    document_extractions {
        uuid id PK
        uuid document_id FK, UK
        text engine "tesseract 5.x"
        text languages "hrv+eng"
        job_status status "queued|processing|done|failed"
        int attempts
        timestamptz next_attempt_at "retry backoff"
        text last_error
        bytea dek_enc
        bytea text_enc
        numeric mean_confidence
        int page_count
        timestamptz started_at
        timestamptz finished_at
        timestamptz created_at
    }
    extraction_findings {
        uuid id PK
        uuid extraction_id FK
        finding_kind kind "lab_value|medication|diagnosis_text|date"
        bytea dek_enc
        bytea payload_enc "proposed structured value"
        finding_status status "pending_review|accepted|rejected"
        uuid reviewed_by FK
        timestamptz reviewed_at
        text created_record_type "e.g. lab_results"
        uuid created_record_id
    }
```

- `document_extractions` doubles as the OCR job queue: worker picks `status = 'queued' AND next_attempt_at <= now()` with `FOR UPDATE SKIP LOCKED`. Index on `(status, next_attempt_at)`.
- Extracted text and findings never go straight into the chart: a doctor accepts each finding, and only then is a real row (e.g. `lab_results`) created and linked back.

## 7. Audit and outbox

```mermaid
erDiagram
    staff ||..o{ audit_events : "performs (no FK)"
    audit_events {
        bigint id PK "identity, PK (id, occurred_at) for partitioning"
        timestamptz occurred_at "partition key, monthly"
        uuid actor_id "null for system / webhook"
        staff_role actor_role
        text action "read|create|update|sign|amend|print|break_glass|login|..."
        text entity_type
        uuid entity_id
        uuid patient_id "index, for 'who saw my data' reports"
        inet ip
        text user_agent
        text request_id "trace id"
        text reason
        jsonb metadata "never PII"
    }
    outbox_events {
        uuid id PK
        text aggregate_type
        uuid aggregate_id
        text type "lab.critical_result, ..."
        jsonb payload "ids only, no PII"
        int attempts
        timestamptz created_at
        timestamptz published_at "null = pending"
    }
```

- `audit_events` has no FKs on purpose (append only, partitioned, must survive anything), and an UPDATE/DELETE-blocking trigger.
- `outbox_events`: partial index `(created_at) WHERE published_at IS NULL`. Written in the same transaction as the change (e.g. critical lab result), sent by a poller (email via SES/Mailpit).

## Migration order (by slice)

| Slice | Tables |
|---|---|
| 1 | enums, `departments`, `staff`, `refresh_tokens`, `doctor_nurse`, `audit_events` (+ partitions, trigger) |
| 2 | `patients`, `patient_contacts`, `allergies`, `consents`, `doctor_patient` |
| 3 | `encounters`, `icd10_codes` (+ seed), `diagnoses`, `clinical_notes`, `break_glass_access`, immutability triggers |
| 4 | `medications` (+ seed), `prescriptions`, `medication_administrations` |
| 5 | `observations` |
| 6 | `lab_tests` (+ seed), `lab_orders`, `lab_order_tests`, `lab_results`, `outbox_events` |
| 7 | `wards`, `beds`, `admissions`, `bed_assignments` |
| 8 | `documents` |
| 8b | `inbound_emails`, `document_extractions`, `extraction_findings` |
| 9 | `appointments` |

### As built: vitals and lab in clinical, notifications in documents (2026-11-19)

- `observations` (vitals): PARTITION BY RANGE (`recorded_at`), monthly partitions + DEFAULT; PK `(id, recorded_at)`; `partitionMaintenance` (libs/db) keeps this month + 2 ahead (also used for `audit_events` now). Types with fixed units: bp (value = systolic, value2 = diastolic), pulse, resp_rate, temperature, spo2, weight, height, pain, glucose. **Values are encrypted** with the patient's key (`value_enc`, `value2_enc`); plausibility ranges checked on input. Trigger: only `active -> entered_in_error` (with `error_reason`).
- Lab: `lab_tests` (14 LOINC tests seeded, one adult reference range + critical limits), `lab_orders` (ordered -> collected -> resulted | cancelled; worklist partial index), `lab_order_tests` (PK order + test), `lab_results` (append-only, **value encrypted**, `flag` plain: normal/low/high/critical_low/critical_high, corrections as new rows with `corrects_id` unique + `correction_reason`), `critical_result_acks` (doctor saw a critical result; time to ack = metric).
- Critical result -> `lab_result.critical` (topic `clinical.lab`, ids + test code + flag only) -> documents emails the ordering doctor via SES with **no patient details**, only a link.
- documents DB: `staff_contacts` (from identity's `staff.changed`, topic `identity.staff`: id, role, work email, active), `notifications` (unique `source_event_id` = one email per event; `failed` with reason when the doctor has no contact, never retried forever).

### As built: admissions service (2026-11-19)

- Own database `admissions`. `wards` (code unique), `rooms` (unique per ward), `beds` (unique per room, `is_active` = out of service only when empty).
- `admissions`: `active -> discharging -> discharged`; partial unique `(patient_id) WHERE status IN ('active','discharging')` (one open admission per patient); `encounter_id` unique (one admission per inpatient visit, which must be open and of type inpatient in the local `encounter_copy`).
- `bed_stays`: who lies in which bed, when. Partial unique `(bed_id) WHERE ends_at IS NULL` (one patient per bed) and `(admission_id) WHERE ends_at IS NULL` (one bed per patient). A transfer ends one stay and starts the next in one transaction.
- `discharge_steps (admission_id, step)`: progress of the discharge saga (`close_encounter`, `stop_medication`: pending/done/failed).
- Discharge saga, orchestrated by admissions on topic `admissions.discharge` (keyed by admission): close the visit in clinical first (the only step that can fail, e.g. unsigned notes), then stop the visit's prescriptions in medication, then free the bed. A failure only reverts admissions' own state (back to `active` + `discharge_failure`), so no other service ever has to undo anything.
- `admission.changed` (topic `admissions.admissions`, compacted): full state with ward/room/bed. patients keeps `admitted_copy` from it for the reception visitor lookup (admitted patients only, never one with an active `no_visitor_disclosure` consent; audited with the disclosed patient ids).

### As built: documents and printing (2026-11-19)

- `documents` (documents service DB): index of S3 objects. Kind `upload | prescription | lab_report | discharge_letter`; uploads go `pending -> ready | rejected`, generated PDFs are `ready` at once. S3 key `patients/<patientId>/<documentId>` (never the original file name); `sha256` required when ready (proves a printed paper matches the stored original: the document id is printed in every page footer).
- Bucket `fake-hospital-documents`: private (public access blocked), SSE-KMS with `alias/fake-hospital-documents` on every object.
- Upload: row created as `pending` first, browser PUTs straight to S3 with a 5-minute signed URL (type, size and encryption signed), then `complete` checks the real size and the first bytes (PDF/JPEG/PNG magic bytes); bad files are deleted and the row says why. Download: 60-second signed URL with a neutral file name, audited.
- Printing reads its data from the owning services **as the requesting user** (forwarded token): each service checks access and audits the read; documents never sees more than the user. So the discharge letter is printed on demand by a doctor and needs a signed discharge note. PDFs: pdfkit + DejaVu Sans (č, ć, đ), patient identification on every page, no patient name in the PDF metadata.

### As built: email intake + OCR (2026-11-19)

- Webhook `POST /api/documents/intake/sendgrid/<secret>` (SendGrid Inbound Parse, faked locally by `apps/documents/scripts/fake-sendgrid.mjs`). Unknown secret = 404. The gateway allows 30 MB bodies on this path only (1 MB elsewhere).
- `inbound_emails`: one row per email, `UNIQUE (message_id_hash)` (SendGrid retries). Sender, subject, body encrypted with the email's OWN data key (`dek_enc`): at arrival we may not know whose it is. Status `matched | needs_review | rejected` + `reason`.
- `inbound_attachments`: max 10 per email, 10 MB each, only real PDF/JPEG/PNG (magic bytes); rejected ones recorded but not stored. Accepted ones in S3 `inbound/<emailId>/<attachmentId>`; once matched they become `documents` (kind `email_attachment`).
- Matching: SPF pass + DKIM pass + exactly one patient with that email + `email_documents` consent (asked to patients through the internal route `POST /internal/patients/match-sender`, service token, never via the gateway) -> doctor = the `docs+<inbox code>@` doctor if they treat the patient, else the primary doctor. Anything else -> `needs_review` -> reception assigns (patient must have an active care team) or rejects (files deleted).
- `document_extractions`: the OCR job queue + result (claim with `FOR UPDATE SKIP LOCKED` + 5 min lease, 3 attempts with backoff). Separate worker process (`node dist/src/worker.js`, Docker target `worker` with tesseract hrv+eng + poppler): pdftotext first, OCR only for scans. Text encrypted.
- `extraction_findings`: values the rules found (test code, encrypted value and source line, unit seen). Never auto-imported: a doctor accepts (-> external lab result in clinical, written as that doctor, optional corrected value + sample date) or rejects with a reason.
- clinical `lab_orders`: `source internal|external`, `encounter_id` optional for external only, `source_document_id`; external criticals don't send the critical-result email.
- Service-to-service auth (`@Internal('documents')` in libs/auth): static per-service tokens (`INTERNAL_TOKENS` on the receiver, `SERVICE_TOKEN` on the caller), constant-time compare, `/internal/*` refused by the gateway.

### As built: appointments in admissions (2026-11-19)

- `doctor_availability`: working hours per doctor, weekday (ISO 1-7), local start/end time, slot length 5-240 min, valid from/to dates. Overlapping windows for the same doctor and day are refused (checked under an advisory lock per doctor).
- `appointments`: `booked | cancelled | completed | no_show`, visit type `first_visit | follow_up | procedure | results` (no free-text reason: admissions stores no health data). **No double booking is a database rule**: two EXCLUDE constraints (btree_gist) on `tstzrange(starts_at, ends_at, '[)')` WHERE status = 'booked': none per doctor, none per patient. Cancelling frees the time. Declared on the entity with `@Exclusion` so the drift check matches.
- Free slots: one SQL query (working hours cut into slots, minus booked, future only), local time `Europe/Zagreb` converted with `AT TIME ZONE`, so DST days are right. A booking must be exactly one of the free slots; a race between two bookings ends in `409 slot_taken` from the constraint.
- `known_patients` (from `patient.registered`) and `staff_copy` (from `staff.changed`): booking needs an existing patient and an active doctor.
- `appointment.changed` (topic `admissions.appointments`, compacted): ids, times, type, status. For reporting (slice 10) and reminders later.

### As built: reporting service (2026-11-19)

- Own database `reporting`: a read model built only from events (CQRS). Reports never query clinical databases.
- **Privacy rule: no patient ids, names or free text in this database.** Tables are facts: `wards` (beds in service, from `ward.changed`), `admission_facts` (ward, status, admitted/discharged times), `appointment_facts` (doctor, time, type, status), `critical_result_facts` (test, flag, time), `diagnosis_facts` (ICD-10 code, rank, status, time, revision link). Patient ids arriving in events are dropped by the projection.
- New events for it: `ward.changed` (admissions, compacted), `admission.changed` now carries admitted/discharged times, `diagnosis.recorded` (clinical, compacted, de-identified: no patient or encounter id).
- Reports (`/api/reporting/reports/...`): `occupancy` (now), `admissions` (admissions, discharges, average length of stay per ward), `appointments` (per doctor, no-show rate; a doctor only sees their own), `diagnoses` (current diagnoses per code, **counts below 5 shown as "<5"**), `critical-results` (per day and test). Periods in local time, max 366 days.
- Rebuild: compacted topics can rebuild the read model from scratch; `clinical.lab` keeps 7 days, so older critical results would need a backfill.


### As built: births (slice 12, 2026-11-26)

- **admissions**: `wards.kind` (`general | delivery | maternity | nursery | nicu`, CHECK).
  - `deliveries`: one labor. `in_labor -> delivered | cancelled`; partial unique `(mother_patient_id) WHERE status = 'in_labor'` (one labor at a time), CHECKs tie `delivered_at` / `cancelled_at + cancel_reason` to the status. FK to the mother's admission.
  - `delivery_team (delivery_id, staff_id)`: role `doctor | nurse` (from `staff_copy`). **Append-only** (trigger `reject_append_only_change`, raw SQL in the migration).
  - `births (baby_patient_id PK)`: the baby's patient id is made here (uuidv7) and handed to the other services; `birth_order` unique per delivery (twins A/B), `sex`, `born_at`, `primary_doctor_id`, `baby_admission_id` (unique), status `registering | ready | failed`.
  - `birth_steps (baby_patient_id, step)`: `register_patient | grant_access | open_encounter`, `pending | done | failed | timed_out` (10 min sweep, retry endpoint).
  - The baby's admission + bed stay are normal `admissions` / `bed_stays` rows: the unique indexes keep one baby per cot.
- **patients**: `first_name` nullable, CHECK `first_name IS NOT NULL OR born_at_enc IS NOT NULL` (only a newborn may have no name). `born_at_enc` (AES-GCM, patient's key). `patient_relations (patient_id, related_patient_id, kind)`: kind `mother`, unique `(patient_id, kind)`, not self, both FKs to patients.
- **identity**: `doctor_patient.kind` adds `delivery`. New `nurse_patient` (patient, nurse with role-safe FK, kind `delivery`, `ends_at` NOT NULL and after `starts_at`). Published as `nurse_patient.changed` on `identity.access`.
- **every access copy** (patients, clinical, medication, documents, admissions, live): `access_nurse_patient`. The access rule for nurses = through a doctor OR her own active `access_nurse_patient` row.
- **clinical**: observation types `apgar_1`, `apgar_5`, `apgar_10` (0-10, whole numbers).
