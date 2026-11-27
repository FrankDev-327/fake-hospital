# fake-hospital: backend plan

Goal: a paperless hospital backend. Doctors, nurses and lab staff record everything about a patient (who they are, what they have, what they take, what was done) in one place. Paper only exists when someone explicitly prints a document (prescription, discharge letter, lab report), and that PDF is generated from the data, never the other way around.

Frontend comes later and only talks to this API.

## 1. Stack

Same as fake-alzura so nothing new has to be learned on the infra side:

- NestJS 12 (ESM) + TypeScript, pnpm via corepack
- PostgreSQL + TypeORM, QueryRunner API migrations, `synchronize: false`
- Zod Standard Schema DTOs (`@Body({ schema })`)
- Floci (fake AWS): S3 for scans/attachments/generated PDFs, KMS for field encryption, SES for notifications
- Redis only if a real need shows up (sessions/rate limits); not on day one
- Docker compose, Prometheus + Grafana + OpenTelemetry/Tempo, k6 for load tests
- Vitest unit + e2e
- SendGrid Inbound Parse for documents patients send by email, Tesseract (native `tesseract-ocr` + `hrv` language pack, `poppler-utils` for PDFs) for OCR, run by a worker process from the same codebase

Database schema and diagrams: `docs/database.md`.

## 1b. Deployment: one install per hospital

- The product is installed **per hospital**: each hospital runs its own copy of the API on its own server with its own Postgres, S3 bucket and KMS keys. No multi-tenancy, no `hospital_id` on every row.
- Why: hospitals sit in different places, data stays on the hospital's own servers (GDPR, local rules), one hospital going down doesn't affect another, and the code stays simpler.
- A patient who goes to two hospitals has **two separate records**, one in each. Sharing between hospitals (referrals, national systems like CEZIH) is a later integration, not part of the core.
- Hospital name, address, logo and settings come from config, used for example in printed PDFs.
- ~~One service (modular monolith), one database per install.~~ **Changed 2026-11-18: microservices.** Reason (Franjo, short version; full reason coming later): many users, and it's a hospital, so everything must stay up and no service's downtime may take the others down. Service split, communication and HA setup are being discussed (see section 12).

## 2. Who uses it (roles)

| Role | Can do |
|---|---|
| `doctor` | everything clinical: diagnoses, prescriptions, notes, orders, discharge |
| `nurse` | vitals, give medication (and record it), nursing notes, see orders |
| `lab_tech` | see lab orders, enter results |
| `pharmacist` | see and dispense prescriptions |
| `receptionist` | register patients, appointments, admissions; no clinical data |
| `admin` | staff accounts, departments, wards, beds, catalogs |

### Who sees which patients

Role alone is not enough. Access follows assignments:

- **Doctor → own patients only.** A patient is assigned to a doctor (`doctor_patient`, with start/end dates). A doctor sees and works on the patients assigned to them and nobody else's. Patient lists, search and every chart endpoint filter by that.
- **Nurses work under doctors.** An admin assigns nurses to a doctor (`doctor_nurse`). A doctor can have many nurses. A nurse sees only the patients of the doctor(s) they're assigned to, and does nurse things there (vitals, recording doses, nursing notes), no prescribing or diagnosing.
- **Moving a patient to another doctor** (handover, shift change, referral inside the hospital) is an explicit action: the old assignment gets an end date, the new one starts. Both are audited. Option: a temporary *shared* assignment for a consultation, so a second doctor can see the patient for a limited time.
- **Lab techs and pharmacists** don't browse charts. They only see their work items (lab orders, prescriptions to dispense) with the minimum patient data needed.
- **Receptionists** see demographics and appointments only, no clinical data.
- **Admins** manage staff and assignments but can't read clinical data.
- **Emergency (break-the-glass):** if a doctor really needs a patient who isn't theirs, they give a reason, get read access for a short time, and it's flagged in the audit log for review. Can be switched off per install if the hospital doesn't want it.

Enforcement: one access check used by every patient-scoped endpoint (guard + a query scope that adds the assignment join), so a forgotten `WHERE` can't leak another doctor's patients. Requests for a patient you can't see return **404**, not 403, so they don't even reveal that the patient exists. Postgres row-level security can be added on top as a second line of defense.

## 3. Domain areas (one NestJS module each)

| Area | What it holds |
|---|---|
| `staff` | staff accounts, roles, departments, login (JWT access + refresh), MFA later |
| `patients` | demographics, OIB / MBO (HZZO insurance no.), contacts, next of kin, blood type, consents |
| `allergies` | substance, reaction, severity, status |
| `encounters` | a visit: outpatient, emergency, inpatient; reason, department, attending doctor, start/end |
| `diagnoses` | ICD-10 (MKB-10) code, primary/secondary, status (provisional, confirmed, resolved), per encounter |
| `clinical-notes` | SOAP notes, nursing notes, procedure notes; draft → signed → amended |
| `medications` | drug catalog (name, active ingredient, ATC code, form, strength) |
| `prescriptions` | what the doctor ordered: drug, dose, route, frequency, duration, instructions; active/stopped/completed |
| `medication-administrations` | nurse records each dose actually given (or skipped, with reason) = digital MAR |
| `observations` | vitals: BP, pulse, temperature, SpO2, weight, height, pain score, glucose |
| `lab` | lab orders (tests requested) and results with reference ranges + abnormal flags |
| `admissions` | wards, rooms, beds, admit / transfer / discharge |
| `appointments` | scheduling outpatient visits per doctor slot |
| `documents` | uploaded files (scans, imaging reports, signed consents) on S3 + generated PDFs |
| `inbound-email` | SendGrid Inbound Parse webhook: receive patient emails, match sender to patient and doctor, store attachments |
| `ocr` | worker that runs Tesseract on documents, stores the text, proposes findings for the doctor to accept |
| `printing` | builds PDFs: prescription, discharge letter, lab report, sick-leave note |
| `audit` | who read/changed what, when, from where. Append only |

Cross-cutting: `health/`, `metrics/`, `logging/`, `libs/` (encryption, PDF helpers), as in the NestJS layout from fake-alzura.

## 4. Data model (first version)

```mermaid
erDiagram
    DEPARTMENT ||--o{ STAFF : employs
    DEPARTMENT ||--o{ WARD : has
    WARD ||--o{ BED : has
    PATIENT ||--o{ ALLERGY : has
    PATIENT ||--o{ ENCOUNTER : has
    PATIENT ||--o{ DOCUMENT : has
    ENCOUNTER ||--o{ DIAGNOSIS : records
    ENCOUNTER ||--o{ CLINICAL_NOTE : records
    ENCOUNTER ||--o{ PRESCRIPTION : orders
    ENCOUNTER ||--o{ OBSERVATION : records
    ENCOUNTER ||--o{ LAB_ORDER : orders
    ENCOUNTER ||--o| ADMISSION : "inpatient stay"
    ADMISSION }o--|| BED : occupies
    LAB_ORDER ||--o{ LAB_RESULT : produces
    PRESCRIPTION }o--|| MEDICATION : "of drug"
    PRESCRIPTION ||--o{ MEDICATION_ADMINISTRATION : "doses given"
    STAFF ||--o{ ENCOUNTER : attends
    STAFF ||--o{ DOCTOR_PATIENT : "doctor of"
    PATIENT ||--o{ DOCTOR_PATIENT : "assigned to"
    STAFF ||--o{ DOCTOR_NURSE : "doctor has"
    STAFF ||--o{ DOCTOR_NURSE : "nurse works for"
    STAFF ||--o{ AUDIT_EVENT : performs
```

## 5. Rules that make it a "proper" hospital system

These are the parts worth spending time on, and the good interview talking points.

1. **Clinical records are never edited or deleted.** A signed note, diagnosis or result is immutable. Fixing it means an *amendment* (new version linked to the old one, with reason) or marking it `entered_in_error`. History stays readable. Enforced in the DB too (trigger or revoked UPDATE/DELETE on signed rows), not only in code.
2. **Every read of a chart is audited**, not only writes. `audit_event` is append only, partitioned by month. Patients (GDPR) can get a report of who looked at their data.
3. **Sensitive data encrypted at rest and in transit.** KMS envelope encryption (AES-256-GCM) for OIB, MBO, names, contact data, note bodies, diagnosis free text. Blind index (HMAC) on OIB/MBO for lookup and uniqueness. Sealed/Revealed wrappers so nothing leaks into logs or JSON by accident. Same pattern as the IBANs in fake-alzura.
4. **Prescription safety checks** at order time: active allergy matching the drug's ingredient = block (override only with reason), duplicate active prescription of the same ingredient = warning. Drug interactions later.
5. **Medication administration is a fact, not a plan.** A prescription says "500 mg every 8h"; each actual dose is its own row (given / skipped / refused, by whom, at what time). Idempotent so a double tap on the tablet doesn't record two doses.
6. **Bed allocation can't double book.** Partial unique index: one active admission per bed. Transfers are one transaction (end old bed + start new).
7. **Optimistic locking** (`version` column) on things two people edit at once: drafts, prescriptions, admissions. 409 on conflict instead of silent overwrite.
8. **Lab results flagged automatically** against reference ranges; critical values create a notification for the ordering doctor (outbox → SES/email via Floci).
9. **Printing is just a view.** PDFs are generated from current data, stored on S3 with a hash, and the print event is audited. Prescriptions get a QR/verification code.
10. **Times in UTC, `timestamptz`, everywhere.** Codes from standard catalogs (ICD-10, ATC, LOINC for labs) so a FHIR export later is a mapping, not a rewrite.

## 6. Main flows

**Outpatient visit**: receptionist finds/registers patient → appointment → doctor opens encounter → vitals by nurse → doctor writes SOAP note, diagnoses, prescription → signs → prints prescription if needed → encounter closed.

**Inpatient stay**: emergency encounter → admit to ward/bed → daily notes, vitals, prescriptions, nurses record each dose → lab orders → results → transfer if needed → discharge summary (diagnoses, meds on discharge, follow-up) → printed discharge letter → bed freed.

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> signed: doctor signs
    draft --> [*]: discarded (drafts only)
    signed --> amended: amendment with reason
    signed --> entered_in_error: marked wrong
    amended --> amended: further amendment
```

## 7. Build order (re-planned 2026-11-19 for microservices)

Still vertical slices: each one runs in Docker and is tested before the next. The column "Services" says which apps the slice touches.

Services: `gateway`, `identity`, `patients`, `clinical` (incl. lab), `medication`, `admissions` (incl. appointments), `documents` (incl. email intake, OCR worker, printing), `audit`, `reporting`. Repo layout: `apps/<service>` + `libs/` (pnpm workspaces).

| # | Slice | Services | Done when |
|---|---|---|---|
| 0 | Monorepo skeleton: pnpm workspaces, `libs/` (db: naming strategy + migration helpers, crypto: KMS envelope + DEK cache + blind index, outbox + Kafka publisher/consumer, logging with trace id, health), gateway routing to 2 copies of a service, compose with Postgres, Kafka, Floci | gateway, libs | `GET /health` through the gateway is green with 2 copies running, an outbox event written in a transaction shows up in Kafka |
| 1 | Staff, departments, auth (JWT signed by identity, JWKS verified locally in every service), roles, doctor↔nurse and doctor↔patient assignments publishing `assignment.started/ended`; audit consumer with its own DB (existing slice 1 code moves here) | identity, audit, gateway | login through the gateway, every request ends up as an audit row via Kafka; stopping identity doesn't log out users who already have a token |
| 2 | Patients: names plain text + pg_trgm search, OIB/MBO/DOB/contacts encrypted + blind index, consents (incl. `no_visitor_disclosure`), local `patient_access` copy from identity events (`libs/access`), primary + read replica | patients | doctor A gets 404 on doctor B's patient (e2e), reception fuzzy search under target, reads served by the replica, no plain OIB in DB |
| 3 | Encounters, clinical notes (draft/sign/amend, immutable when signed), diagnoses (ICD-10 seed), allergies publishing `allergy.*` events | clinical | full outpatient visit without meds |
| 4 | Drug catalog (seed), prescriptions with allergy/duplicate checks on the local allergy copy (stale = block), per-dose administrations (idempotent) | medication | doctor prescribes, nurse records doses; with clinical stopped, medication still works on its copy |
| 5 | Vitals (monthly partitions) + lab orders/results, abnormal/critical flags, `lab.result.critical` event → email | clinical, documents | critical result emails the doctor (Mailpit); vitals timeline per encounter |
| 6 | Wards, beds, admissions, transfers, discharge as a saga (admissions → clinical closes visit → documents makes the letter, with compensation); visitor lookup = admitted patients without `no_visitor_disclosure` | admissions, clinical, documents, patients | full inpatient stay end to end; a failed step in discharge is compensated |
| 7 | Documents: S3 presigned upload + printing (PDF prescription, discharge letter, lab report) | documents | printable PDF from real data |
| 8 | Email intake (SendGrid webhook, faked locally with a script) + OCR worker (Tesseract) + doctor review of findings | documents, clinical | fake email with a scanned lab report lands on the right patient, doctor accepts a value and it becomes a lab result |
| 9 | Appointments / scheduling | admissions | book, cancel, no double booking per slot |
| 10 | Reporting: read model built from Kafka events, first reports (my patients by diagnosis, ward occupancy) | reporting | a heavy report runs while the clinical DBs show no extra load |
| 11 | Hardening + observability: PgBouncer, Redis cache, SSE push to screens, degraded-mode status, read-only downtime view, metrics/logs/traces/dashboards/alerts (section 11), k6 + failure tests (kill a service copy, kill a DB primary), README with Mermaid | all | k6 passes thresholds and the failure tests keep the hospital working; a run is visible end to end in Grafana |
| 12 | Births: labor ("in labor" list), a nurse or doctor registers the newborn into a cot, mother-baby link, delivery team with first-hour access to the baby (doctors AND nurses), birth saga, Apgar as vitals | admissions, patients, identity, clinical, every access copy | k6 maternity scenario: births ready within seconds, the delivery nurse always sees the baby |

Then: frontend (doctor and nurse screens first).

## 8. Out of scope for now

Billing and insurance claims, HL7/FHIR integration, PACS (real imaging), e-prescription with CEZIH, multi-hospital tenancy, mobile app. Kept in mind in the data model, not built.

## 9. Documents sent by email (SendGrid + Tesseract)

A patient emails a document (lab report from another clinic, referral, scan) and it ends up in their record, linked to them and their doctor.

```mermaid
sequenceDiagram
    participant P as Patient
    participant SG as SendGrid Inbound Parse
    participant API as API (webhook)
    participant S3 as S3 (Floci)
    participant W as OCR worker
    participant D as Doctor
    P->>SG: email to docs+DRCODE@hospital-domain with attachment
    SG->>API: POST multipart (from, to, subject, text, SPF, dkim, attachments)
    API->>API: auth check, dedupe on Message-ID, limits on type and size
    API->>S3: store attachments (encrypted)
    API->>API: inbound_emails + documents rows, match patient and doctor
    API-->>SG: 200 fast (heavy work is async)
    W->>S3: fetch document
    W->>W: PDF has text? pdftotext : pdftoppm + tesseract (hrv+eng)
    W->>API: save text_enc + findings (pending_review)
    D->>API: review findings, accept or reject
    API->>API: accepted finding becomes a real row (e.g. lab_results), audited
```

How the email gets linked:
- **Patient**: the sender address must match the email registered on a patient (blind index), SPF/DKIM must pass, and the patient must have the `email_documents` consent. Email can be spoofed, so the sender alone never decides; anything that doesn't match cleanly goes to `needs_review` for reception.
- **Doctor**: each doctor gets an address like `docs+<inbox_code>@...`. The doctor in the address must be the patient's active doctor; otherwise `needs_review`. If the patient writes to the general address, it goes to their primary doctor.
- **Nothing enters the chart automatically.** OCR text is stored as "patient submitted" and the doctor accepts each proposed value. OCR makes mistakes; a wrong lab value in a chart is a patient safety problem.

Points to keep in mind:
- SendGrid needs a domain with an MX record pointing to it, so locally we fake it: a script (and k6) posts the same multipart body to the webhook.
- The webhook is public: protect it (secret in the URL / basic auth, check whether SendGrid's signed webhook option covers Inbound Parse, rate limit), respond 200 quickly, and dedupe on `Message-ID` because SendGrid retries.
- Attachments come from the internet: allow only PDF/JPEG/PNG (check magic bytes, not the filename), size limit, optional ClamAV scan.
- OCR is CPU heavy, so it runs in a separate worker process (same image, different entry command), with retries and backoff; the job queue is the `document_extractions` table (`FOR UPDATE SKIP LOCKED`), no Redis needed.
- Extracted text is health data: encrypted like everything else. That means no full text search over it in the DB for now.
- Structured findings (e.g. "Hemoglobin 132 g/L") start with simple rules per known lab report layout; smarter extraction can come later.

## 10. Parked decisions (decide later)

Settled 2026-11-18: ~~one service~~ (changed same day to microservices, see section 12), installed per hospital with its own server/data; doctors see only their own patients; nurses are assigned to doctors and see only those doctors' patients.

Parked, with what each choice changes:

| Question | Options | Impact on the build |
|---|---|---|
| Can a nurse work for more than one doctor at the same time? | yes / no | `doctor_nurse` already allows many-to-many. "No" = one extra partial unique index `(nurse_id) WHERE ends_at IS NULL` |
| Can a patient have more than one doctor at once (surgeon + cardiologist)? | one main + temporary shares / several equal doctors | schema has `kind = primary/shared`. "Several equal" = drop the one-primary index and decide who signs discharge |
| Emergency access to a patient who isn't yours (break-the-glass)? | keep (audited, reviewed) / none | table + endpoint in slice 3; "none" = just don't build them |
| Seed data: realistic fake patients (Croatian names, valid-format OIB)? | yes / minimal | needed anyway for demos and k6 |

## 11. Observability (later, slice 11)

Needed, but built after the domain slices. Same setup as fake-alzura, so the config can be copied:

| Piece | Role |
|---|---|
| **Prometheus** | stores metrics; the API exposes `GET /metrics` (prom-client), k6 pushes its results via remote write |
| **OpenTelemetry** | traces from the API and the OCR worker (http, express, Nest, pg instrumentations), preloaded with `node --import tracing.js` |
| **Tempo** | stores the traces (backend storage on Floci S3) |
| **Loki** | stores the logs (JSON logs from the containers) |
| **Grafana Alloy** | collects logs from Docker, forwards traces to Tempo |
| **Grafana** | dashboards and alerts, provisioned from the repo (`monitoring/`), links logs ↔ traces by trace id |

What to measure:
- **RED per endpoint**: request rate, errors (4xx/5xx separately), duration histogram (p50/p95/p99).
- **Hospital specific**: prescriptions created, allergy blocks and overrides, doses recorded (given/skipped/refused), active admissions and free beds per ward, critical lab results and time until the doctor is notified, break-the-glass uses, access denied (404 on someone else's patient).
- **Email + OCR**: inbound emails by outcome (matched / needs_review / rejected), OCR queue depth and oldest job age, OCR duration per page, OCR failures, findings accepted vs rejected.
- **Health of the system**: DB pool usage, slow queries, outbox backlog, audit insert failures (an audit write that fails must fail the request).
- **Health check**: `GET /health` (terminus) checking Postgres and S3.

Alerts (first set): 5xx rate, p95 latency, OCR queue age, outbox backlog, critical-result notification delay, unusual break-the-glass count, audit partition for next month missing.

Health data rule for observability: **no personal data in metrics, logs or traces**. No patient ids or names as metric labels (also cardinality), logs carry ids only (never names, OIB, note text), pg instrumentation without query parameters, request bodies never logged. Grafana itself is staff/admin only.


## 12. Microservices (decided 2026-11-18/19)

- Microservices instead of a modular monolith, one install per hospital. Goal: high availability, no single service outage stops the hospital.
- Full design and all decisions: `docs/microservices.md` (services, HA, access check option A, sagas, Kafka + outbox, REST, one repo, data and load).
- Build order re-planned per service in section 7.
- Slice 1 code (staff, refresh_tokens, doctor_nurse, audit_events, departments) was written as one app; it moves into `apps/identity` and `apps/audit` in slices 0 and 1.

## Slice 11 as built (2026-11-19, written + compiled, NOT run)
- Break-the-glass (identity, 4 h, admin review), discharge saga timeouts/retry/abort, critical lab escalation (15/30 min) + appointment reminders (documents).
- Observability: @hospital/metrics, @hospital/telemetry, Alloy -> Prometheus/Loki/Tempo, Grafana :3030, alerts.
- Resilience: PgBouncer, Redis access cache, live SSE service, degraded health + gateway /status features, patients read-only mode on primary loss, ward downtime PDFs every 15 min.
- Tests: load-tests/ (k6 45 min, profile `load`), scripts/chaos.sh (5 failure tests), scripts/first-run.sh (migrations up/down/up + drift, admin, smoke), scripts/smoke.mjs (end-to-end).
- Unverified until the first run: pgbouncer image tag, Alpine tesseract packages, worker claim SQL, free-slots SQL, EXCLUDE, migrations, Floci hooks, replication containers, k6 endpoint shapes.

## Slice 12: births (decided with Franjo 2026-11-26, written + built)

Decisions:
- **A nurse or a doctor** registers the birth (and starts the labor): a mother can't wait for a doctor.
- **"In labor" is a state of a delivery, not of the patient**: `deliveries` (admissions) `in_labor -> delivered | cancelled`. The ward filters on it (`GET /admissions/deliveries?status=in_labor`). Labor can only start while the mother lies in a ward of kind `delivery`.
- **Ward kinds**: `general`, `delivery` (rađaonica), `maternity` (mothers after birth, babies rooming in), `nursery`, `nicu`. A newborn's cot is a bed in a maternity, nursery or NICU ward, so moves (room A -> room B) are ordinary `bed_stays` for the baby and the mother alike.
- **The baby is its own patient from the first minute**: own MRN and chart, **first name null** until the parents choose one (allowed only for patients born here, CHECK), the mother's last name, **no OIB/MBO**, exact birth time encrypted (`born_at_enc`). Never shown by the front-desk visitor lookup.
- **No chain doctor -> mother -> baby.** Three separate facts: family (`patient_relations`, baby -> mother, permanent), history (`delivery_team`, append-only: who helped), care (assignments: change all the time).
- **First hour**: every doctor AND nurse of the delivery team sees the newborn for 60 min after the birth is registered (`doctor_patient` kind `delivery`, and the new `nurse_patient`: a nurse's own access, not through a doctor, only `delivery`, always time-limited). The registering nurse/doctor is added to the team automatically.
- **The baby gets a primary doctor at birth** (`primaryDoctorId`, a pediatrician on duty), so after the first hour the chart is still reachable without break-the-glass.
- **Deliveries live in admissions, the birth is a saga** orchestrated by admissions (see README "Birth saga").
- Apgar 1/5/10 min, weight and length are vitals of the baby's visit (encrypted, never edited, like every reading). Gestational age and delivery mode are not modelled yet.

Not done: NICU flows, a midwife role, abduction / wristband alarms, stillbirth and neonatal death, frontend screens.

## Frontend gaps (2026-11-27, written + built, NOT run)

From `fe-fake-hospital/docs/plan.md` section 7:
- identity: `GET /staff/doctors` (receptionist, admin, nurse, doctor) and `GET /staff/nurses` (nurse, doctor): active staff cards, sorted by name.
- admissions: `GET /doctors/:id/appointments` items carry `patient: { mrn, firstName, lastName }` from patients' new `POST /internal/patients/cards` (service token `ADMISSIONS_SERVICE_TOKEN`). Patients down = list without names, `patientNamesAvailable: false`.
- clinical: `GET /lab-tests` (catalog, limits as numbers).
- reporting: `GET /reports/trends?from&to&ward=` and `GET /reports/medication?from&to`. New de-identified facts (no patient ids): `dose.recorded` (medication), `birth.recorded` (admissions, keyed by the baby's admission), `admission.age_group.recorded` (patients decrypts the DOB and sends only the group), `patient.registered` counted by event id. Migration `TrendFacts`. Admissions from before this have no age group (`ageGroupUnknown`).
- live: `bed.changed { wardId }` published by admissions for every ward an admission change touched; `GET /stream?wards=<id>,...` forwards it (and `ward.changed`) to ward boards.
- Checked: all apps build; reporting migration + drift check and the trends/medication SQL tested on Postgres 16 with sample facts. Not run end to end (Docker).
