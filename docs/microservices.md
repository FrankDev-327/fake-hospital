# fake-hospital: microservices proposal

Status: **proposal, nothing decided yet** (2026-11-18). Replaces the "one service (modular monolith)" idea in `plan.md`.

Why the change (short version): lots of people will use the app, and since it's a hospital everything has to stay up. One service going down must not take the others with it. Full reason to be added later.

## 1. What real systems do (research)

- **NHS Spine (UK national health platform)** is moving from one big codebase to microservices. Each function (patient demographics, for example) runs as its own service in the cloud.
- **Uptime numbers:** NHS estimated one cloud region tops out at about **99.89%**. Getting to 99.99% means running in more than one region. NHS's own top tier ("Platinum", which includes Spine) only asks for **99.9%**.
- **Lessons from hospital record-system outages:**
  1. **Partial outages are the hardest.** When some screens work and others don't, staff can't tell what's broken. The app has to show clearly when something is degraded.
  2. **The read-only backup view has to live outside the main system.** If it shares the same servers, it goes down at exactly the moment you need it.
  3. **Shared dependencies are the real single points of failure**, mostly the login/identity service and the integration layer.
  4. **Whatever gets written on paper during an outage has to be typed back in afterwards**, and mistakes are common at that step.
- Most "zero downtime hospital" case studies (Red Hat, Stratus, load balancer vendors) are marketing, so their numbers can't be trusted.

## 2. Proposed services

| Service | What it holds | Tables (from database.md) |
|---|---|---|
| `gateway` | routing, rate limits, checks the login token, adds a trace id | none |
| `identity` | staff, login, roles, departments, doctor/nurse/patient assignments | staff, refresh_tokens, departments, doctor_nurse, doctor_patient |
| `patients` | patient personal details, encrypted OIB/MBO, contacts, consents | patients, contacts, consents |
| `clinical` | visits, notes, diagnoses, allergies, vitals | encounters, clinical_notes, diagnoses, allergies, observations |
| `medication` | drug catalog, prescriptions, a record of each dose given | medications, prescriptions, medication_administrations |
| `lab` | lab orders and results | lab_orders, lab_results |
| `admissions` | wards, beds, admit/transfer/discharge, appointments | wards, rooms, beds, admissions, appointments |
| `documents` | S3 files, email intake, OCR worker | documents, inbound_emails, document_extractions, extraction_findings |
| `printing` | builds PDFs from data | none (reads through APIs/events) |
| `audit` | listens to every service's events, append only | audit_events |

Open question: is this too many? A smaller first version could merge `lab` into `clinical` and `printing` into `documents` (8 services).

```mermaid
flowchart LR
  FE[Frontend] --> GW[gateway]
  GW --> ID[identity]
  GW --> PA[patients]
  GW --> CL[clinical]
  GW --> ME[medication]
  GW --> LA[lab]
  GW --> AD[admissions]
  GW --> DO[documents]
  GW --> PR[printing]

  ID & PA & CL & ME & LA & AD & DO --> K[(Kafka)]
  K --> AU[audit]
  K --> CL & ME & LA & AD & DO

  ID --- DB1[(identity db)]
  PA --- DB2[(patients db)]
  CL --- DB3[(clinical db)]
  ME --- DB4[(medication db)]
  LA --- DB5[(lab db)]
  AD --- DB6[(admissions db)]
  DO --- DB7[(documents db)]
  AU --- DB8[(audit db)]
  DO --- S3[(S3)]
```

## 3. How each one stays up

| Problem | What we do |
|---|---|
| one DB goes down | each service has its own database, so only that service is affected |
| one copy of a service crashes | at least 2 copies of each service behind the gateway, health checks (live/ready) |
| a service another one depends on is down | events through Kafka using the **outbox pattern** (the event is saved in the same transaction as the data, then published). If medication is down, clinical keeps working and medication catches up afterwards |
| a direct call hangs | timeouts + retries with backoff + **circuit breaker** on every service-to-service call |
| identity (login) goes down | each service checks login tokens itself with identity's public key (JWKS, cached), so doctors can still work. Only new logins and token refresh stop |
| Postgres primary dies | primary + 2 synchronous replicas for `patients` (no committed write lost), automatic failover (Patroni or a managed DB later; locally no automatic failover) |
| the whole system is down | **read-only downtime view**: a periodic snapshot of each ward's active patients (meds, allergies, last vitals) somewhere else, so it survives the main outage |
| staff don't know what's broken | gateway exposes service status, frontend shows a "degraded" banner per feature |
| deploys | rolling deploys, migrations always backwards compatible (expand → migrate → contract), so no downtime on release |

## 4. The hard part: "a doctor only sees their own patients"

Assignments (`doctor_patient`, `doctor_nurse`) live in `identity`, but every service needs to check them.

| Option | How | Problem |
|---|---|---|
| **A. Each service keeps a local copy (recommended)** | identity publishes `assignment.started` / `assignment.ended` events, each service keeps a small `patient_access` table and runs the same access query as before | a few seconds of delay after a handover |
| B. Ask identity on every request | HTTP/gRPC call to check access | slower, and if identity is down nothing works, which is the opposite of what we want |
| C. Put the patient list in the JWT | the token says which patients you can see | tokens get huge and are out of date until refreshed |

Ending access (handover) should be applied right away. Option A with events is quick enough, and the old doctor's token doesn't hold the patient list, so it can't be abused.

## 5. Things that used to be one transaction

In the monolith these were one DB transaction. Now they cross services:

- **Prescribing (allergy check):** medication needs the patient's allergies, which live in clinical. Medication keeps a local copy of allergies from events. If the copy is stale, the prescription is blocked rather than allowed (safe default).
- **Discharge:** admissions frees the bed, clinical closes the visit, printing makes the letter. Done as a **saga**: admissions publishes `discharge.requested`, each service does its part and replies, with compensation steps if one fails.
- **Audit:** every read and write becomes an event. Audit must never lose one, so the outbox again. If audit is down, events wait in Kafka, they don't fail the request.

## 6. Still to decide

1. ~~Do we still install one copy per hospital, or run one shared cloud for many hospitals?~~ **Decided 2026-11-19: one copy per hospital.** A shared cloud is one failure domain: if it goes down, every hospital goes down at once. No `hospital_id`, no multi-tenancy.
2. **Decided 2026-11-19: Kafka** (like fake-bolt), with the outbox pattern.
3. **Decided 2026-11-19: REST** between services (timeouts, retries, circuit breaker). No gRPC.
4. **Decided 2026-11-19: start with 8 + reporting**: `lab` merged into `clinical`, `printing` into `documents`, `audit` stays its own consumer, plus a new `reporting` read-model service (section 8). Can be split again later.
5. **Decided 2026-11-19: option A** (local `patient_access` copy from identity events).
6. **Decided 2026-11-19: one repo**, pnpm workspaces, shared `libs/` for encryption and the access check.
7. **Decided 2026-11-19: Docker Compose with 2 copies per service + Kafka first.** Kubernetes (k3d) maybe later as an extra.
8. **Decided 2026-11-19: local Postgres = one server, one database + one user per service** (no service can read another's DB), plus `patients` on its own primary + replica to show replication. Real installs give each service its own server. Reason: a laptop can't run 9+ Postgres containers.

## 7. What happens to the code already written

Slice 1 (departments, staff, refresh_tokens, doctor_nurse, audit_events) was built as one app. It moves into `identity` (everything except audit) and `audit`. The migration helpers, naming strategy and Dockerfile go into the shared lib or get copied into each service.

## 8. Data and load (decided 2026-11-19)

Worry: the data grows forever and many doctors, nurses and staff query at the same time, plus reports. The DB must not collapse or time out, and there must be no downtime.

Rough numbers for a very big hospital (KBC Zagreb size): ~1,800 beds, a few thousand staff, 1,000 to 2,000 people logged in at once, a few hundred requests per second at peak. Postgres handles thousands of indexed queries per second, so volume alone is not the risk. These are:

| What kills the DB | What we do |
|---|---|
| too many connections (services x copies x pool size) | **PgBouncer** in front of each DB, small pools |
| bad queries (no index, no limit, big `OFFSET`) | index on every filter, keyset pagination, `statement_timeout` (~5s) so one bad query can't block everyone |
| reports running on the clinical DBs | a separate **`reporting` service** builds its own denormalized tables from Kafka events (CQRS read model). Reports never touch clinical DBs; if reporting is slow or down, charting is not affected |
| tables that grow forever (vitals, medication doses, audit) | **monthly partitions**, old months moved to cheaper storage |
| screens polling every few seconds | no polling: events from Kafka are **pushed** to screens with SSE/WebSocket, only when something changed |

**Writes vs events:** clinical writes (signing a note, giving a dose) stay synchronous so the user knows it's saved. Everything after it (audit, reports, notifications, access lists, lab orders) goes through Kafka; a slow consumer just lags, the doctor never waits.

**Redis cache, with care (medical data):**
- cache freely: drug catalog, departments, `patient_access`
- short TTL, wiped by events: patient summary screen
- never from cache: allergies when prescribing (always read the real data, safety first)

**DB zero downtime:** primary + streaming replica with automatic failover (Patroni in production), read-heavy screens can read from the replica, expand/contract migrations so no table lock freezes a deploy. DB per service, so one bad DB only hurts one service.

**Read replicas (decided 2026-11-19):** for read-heavy services (`patients`, `clinical`) the primary takes writes and 1+ replicas take reads, using TypeORM's `replication: { master, slaves }` config. Replicas are a few ms behind, so: right after a write, read from the primary (read-your-own-writes, e.g. reception registers a patient and opens them straight away), and safety reads (allergies at prescribing) always go to the primary. Replicas help with many reads, not with table size (that's partitions/archiving) or many writes. Locally: one replica for `patients` to show it.

**Synchronous replication for patient data (decided 2026-11-20):** patient data can't be lost, so `patients-db` now has **2 replicas** and replication is **synchronous**: a `COMMIT` only returns to the service once at least one replica has the change flushed to its disk.

- Settings (primary): `synchronous_standby_names = 'ANY 1 (patients_replica_1, patients_replica_2)'`, `synchronous_commit = on`. Each replica reports its name through `cluster_name` (compose `REPLICA_NAME`). Set with `ALTER SYSTEM` in `docker/patients-db/primary-init.sh`, not on the command line, because the image's init scripts run on a temporary server with the same options and would wait forever for a replica that can't connect yet.
- **Why `ANY 1` of 2 and not 1 of 1:** with a single sync replica, that replica going down blocks every write. With `ANY 1` the primary waits for whichever replica answers first, so one replica can die or restart and nothing is visible.
- **Why `on` (remote flush) and not `remote_apply`:** `on` guarantees the data survives losing the primary, which is the goal. `remote_apply` would also make replica reads see the write immediately, but every commit would wait for the replay too. Read-your-own-writes is already handled in the app (read the primary right after a write).
- **Cost:** every patients write pays one network round trip to the nearest replica (well under 1 ms on the same host or rack). Reads are unchanged and are now spread over 2 replicas.
- **Both replicas down:** writes **wait** (they don't fail and they aren't lost) until one replica is back. Reads keep working from the primary. A request that times out meanwhile is already committed on the primary and gets replicated once a replica returns. Postgres then warns "canceled wait for synchronous replication".
- **Failover:** in production, Patroni with `synchronous_mode: true` only promotes a replica that was in sync, so no committed patient write is lost when the primary dies. Locally there is no automatic failover; the setup shows the commit guarantee and the chaos test `kill-patients-replica`.
- Other databases (the shared Postgres behind PgBouncer) stay as they are for now. The same pattern applies to them in production, clinical first.

**Proof:** k6 in slice 10, e.g. ~1,000 virtual users charting while a big report runs, p95 must stay under target.

## Sources

- [NHS Digital: 5 key themes for the future of the Spine](https://digital.nhs.uk/blog/tech-talk/2020/5-key-themes-for-the-future-of-the-nhs-spine)
- [NHS England picks Aire Logic for Spine platform](https://ukauthority.com/articles/nhs-england-picks-aire-logic-for-spine-platform)
- [NHS service classifications (Platinum = 99.9%)](https://nhsd-proxy.openprescribing.net/services/cloud-centre-of-excellence/cloud-security-good-practice-guide/9.-appendix-b-service-classifications)
- [EHR downtime procedures guide](https://www.accountablehq.com/post/ehr-downtime-procedures-step-by-step-guide-checklists-and-recovery-plan)
- [When a web server crash becomes a clinical problem](https://www.paubox.com/blog/when-a-web-server-crash-becomes-a-clinical-problem)
- [Health system CIOs on EHR downtime resilience](https://www.pulse.bot/healthcare/podcasts/health-system-cios-say-ehr-downtime-resilience-requires-organization-wide-ownership-rehearsed-plans-da233c78-1721-4faa-ba0c-5993e2b152b4)
- [Scaling to 50K users: resilient enterprise EHR](https://www.capminds.com/blog/scaling-to-50k-users-how-to-architect-a-resilient-enterprise-ehr/)
- [NGINX: mission-critical patient care on Kubernetes](https://f5.com/company/blog/nginx/mission-critical-patient-care-use-case-became-kubernetes-odyssey)

## 9. Births (slice 12, 2026-11-26)

A second saga, orchestrated by admissions like discharge, on topic `admissions.births` keyed by the baby's patient id. Unlike discharge, its three steps don't depend on each other, so they're sent **at once**:

| Step | Service | Does | Idempotent by |
|---|---|---|---|
| `register_patient` | patients | baby's record (no first name, no OIB), mother link, `patient.registered` | baby patient id (made by admissions) |
| `grant_access` | identity | primary doctor + team's `delivery` access for 1 h (doctors and nurses) | existing rows per (baby, staff, kind) |
| `open_encounter` | clinical | the baby's inpatient visit | encounter id (made by admissions) |

Everything that can fail on business grounds (open delivery, free cot, active staff of the right role) is checked by admissions in the same transaction that creates the baby's admission, so no step ever has to be undone. Payloads carry ids, sex and birth time only (for a newborn the admission time already tells the birth time; patients stores it encrypted).
