# fake-hospital

A paperless hospital backend built as NestJS microservices: patients, charts, lab, medication, beds, appointments, documents and reports. It's a portfolio project, so the focus is on the hard parts a real hospital system has: who may see which patient, encrypted health data, workflows that span several services, and keeping wards working when parts of the system are down.

> Status: every slice is written and compiles (`pnpm build`). **It hasn't been run against real Postgres, Kafka or Floci yet.** `scripts/first-run.sh` is the checklist for that first run.

## Stack

NestJS 12 (ESM), TypeScript 6, pnpm workspaces · PostgreSQL 18 (one database per service, TypeORM migrations) · Kafka (KRaft) with a transactional outbox and inbox · Redis (access cache) · PgBouncer · Floci (local AWS: S3, KMS, SES) · Prometheus, Loki, Tempo, Alloy, Grafana · k6

## Services

```mermaid
flowchart LR
  FE[Frontend / ward screens] -->|/api/*| GW[gateway]
  FE -->|SSE /api/live/stream| GW
  GW --> ID[identity<br/>staff, login, JWT, assignments, break-the-glass]
  GW --> PA[patients<br/>registry, search, consents]
  GW --> CL[clinical<br/>encounters, notes, diagnoses, allergies, vitals, lab]
  GW --> ME[medication<br/>prescribing checks, doses]
  GW --> AD[admissions<br/>wards, beds, discharge saga, appointments]
  GW --> DO[documents<br/>uploads, printing, email intake, alerts, downtime PDFs]
  GW --> RE[reporting<br/>read model, no patient data]
  GW --> LI[live<br/>change signals over SSE]
  DO --> OCR[documents-ocr-worker]
  ID & PA & CL & ME & AD & DO & RE & LI <-->|events| K[(Kafka)]
  ID & PA & CL & ME & AD & DO & RE & LI --> AU[audit]
  PA --> PDB[(patients-db primary)] ==sync==> PR1[(replica 1)]
  PDB ==sync==> PR2[(replica 2)]
  CL & ME & AD & DO & RE & LI & ID --> PGB[PgBouncer] --> PG[(postgres, one DB each)]
```

## Who may see a patient

Access is checked in every service from a **local copy** of the assignments (built from identity's events), so there's no network call per request. If you're not allowed, you get **404, not 403**, so you can't even tell the patient exists. Positive answers are cached in Redis for 30 s. If Redis is down, the check goes to the database.

```mermaid
flowchart TD
  R[Request for patient X] --> C{Redis: X allowed for user?}
  C -->|hit| OK[200 + read audited]
  C -->|miss / Redis down| DB{local access copy:<br/>primary / shared / emergency / delivery doctor,<br/>nurse of that doctor, or delivery-team nurse}
  DB -->|yes| CACHE[cache 30 s] --> OK
  DB -->|no| NF[404]
  BG[Break-the-glass: reason, 4 h,<br/>admin review queue] -.adds emergency row.-> DB
```

## Events without losing any

Every write stores its event in the **same transaction** (outbox). A relay publishes it to Kafka, and consumers drop duplicates using an inbox table. If Kafka is down, writes still succeed and the events are simply sent later.

```mermaid
sequenceDiagram
  participant S as service
  participant DB as service DB
  participant K as Kafka
  participant C as consumer
  S->>DB: BEGIN, write row, insert outbox_event, COMMIT
  loop relay (advisory lock, one copy)
    DB-->>K: publish unpublished events (idempotent producer)
  end
  K->>C: event
  C->>C: processed_events insert (duplicate = skip) + handle, one transaction
```

## Discharge saga

Admissions orchestrates it. Each step has a 10 min timeout, and a timed-out step can be retried or the discharge aborted.

```mermaid
stateDiagram-v2
  [*] --> discharging: doctor POST /discharge (202)
  discharging --> stop_medication: command to medication
  stop_medication --> close_encounter: done
  close_encounter --> free_bed: done
  free_bed --> discharged
  stop_medication --> timed_out: no reply in 10 min
  timed_out --> stop_medication: POST /discharge/retry
  timed_out --> active: POST /discharge/abort (before close_encounter)
  discharged --> [*]
```

## Births

A nurse or a doctor can do all of it: a mother in labor can't wait for a doctor.

1. The mother is admitted to a bed in a **delivery** ward, and the nurse marks her **in labor**. That's a `delivery` row, not a flag on the patient, so `GET /api/admissions/deliveries?status=in_labor` is the ward's list and the history stays.
2. The baby is born. `POST /api/admissions/deliveries/:id/births` with the cot (a bed in a maternity, nursery or NICU ward), the baby's doctor and the team. It answers **202**.
3. The baby is **its own patient** from the first minute: own MRN and chart, **no first name** until the parents choose one, the mother's last name, **no OIB**, birth time encrypted, linked to the mother.
4. The **delivery team** (doctors AND nurses, the person registering included) sees the baby for its **first hour**, even a nurse who works for another doctor. After that, the baby's primary doctor and their nurses do.
5. Moves of the baby or the mother (room A -> room B) are ordinary bed transfers, so they're tracked like any other. Apgar at 1/5/10 min is recorded as vitals.

There's no chain doctor -> mother -> baby. The **family** link (baby -> mother), the **history** (who helped, append-only) and **care** (who is responsible now) are kept separately, because they change at different times.

**Birth saga**: admissions checks everything that can fail (open delivery, free cot, active staff) and creates the baby's admission in the cot, in one transaction. It then sends three commands **at once**, because none of them depends on the others:

```mermaid
sequenceDiagram
  participant N as nurse
  participant A as admissions
  participant P as patients
  participant I as identity
  participant C as clinical
  N->>A: POST /deliveries/:id/births
  A->>A: baby ids, admission + cot, team, delivered, 3 commands (one transaction)
  A-->>N: 202, births[].status registering
  par
    A->>P: register_patient
    P-->>A: done (record, mother link)
  and
    A->>I: grant_access
    I-->>A: done (primary doctor, team 1 h)
  and
    A->>C: open_encounter
    C-->>A: done (baby's visit)
  end
  A->>A: all done, status ready
```

Each handler is idempotent by the ids admissions made, so a step that times out (10 min) can be resent with `POST /deliveries/:id/births/:babyId/retry`.

## Health data protection

- **Envelope encryption**: each patient has a data key (DEK), wrapped by KMS. Clinical fields are AES-GCM encrypted with the row id as AAD. Names stay searchable through `pg_trgm`, and identifiers (OIB, MBO) are found via blind indexes (HMAC).
- Every read of a patient is audited, and the audit service is append-only.
- Downtime PDFs are AES-256 password-protected. Documents live in S3 with SSE-KMS.

## Patient data: synchronous replication

Patient records are the one thing the hospital can't lose, so the patients database runs as a **primary + 2 replicas with synchronous replication**. When the patients service saves something, the primary **does not answer "saved" until at least one replica confirms it has written the change to its own disk**. If the primary's disk dies one second later, the change is still on a replica.

```mermaid
sequenceDiagram
  participant S as patients service
  participant P as patients-db (primary)
  participant R1 as replica 1
  participant R2 as replica 2
  S->>P: INSERT patient, COMMIT
  P->>P: write WAL to own disk
  par stream the change to both replicas
    P->>R1: WAL
    P->>R2: WAL
  end
  R1-->>P: flushed to disk
  Note over P: ANY 1 of 2 confirmed, the commit is safe on 2 machines
  P-->>S: COMMIT ok
  R2-->>P: flushed to disk (later, not waited for)
```

**What was done (2026-11-20):**
- A **second replica** (`patients-db-replica-2`) with its own volume. Each replica reports a name to the primary (`patients_replica_1`, `patients_replica_2`, via `cluster_name`).
- On the primary: `synchronous_standby_names = 'ANY 1 (patients_replica_1, patients_replica_2)'` and `synchronous_commit = on`. **ANY 1** means the primary waits for whichever replica answers first, so one replica can be down (crash, restart, upgrade) and writes keep working. **on** means "the replica flushed it to disk", the level that protects against losing the primary.
- The settings go in with `ALTER SYSTEM` in `docker/patients-db/primary-init.sh`. If they were on the command line, the image's init step would wait forever for a replica that can't connect yet.
- The patients service now spreads its replica reads (search, lists) over **both** replicas. Reads right after a write and every write still go to the primary.
- New chaos test: `./scripts/chaos.sh kill-patients-replica` kills one replica during the load test. Expected: no errors, and `pg_stat_replication` on the primary shows the other replica as `quorum`, then both again after the restart.

**The trade-off:** every patient write now waits one extra network round trip to the nearest replica, well under a millisecond on the same host. If **both** replicas are down, writes wait until one is back rather than being accepted unprotected. In production, Patroni (`synchronous_mode: true`) would also do automatic failover, only to a replica that was in sync. Locally there is no automatic failover.

Check it on a running stack:

```bash
docker compose exec patients-db psql -U patients -d patients -c \
  "SELECT application_name, state, sync_state FROM pg_stat_replication"
#  patients_replica_1 | streaming | quorum
#  patients_replica_2 | streaming | quorum
```

## When things break

| Failure | What staff see |
|---|---|
| One copy of a service dies | Nothing. The gateway sends traffic to the other copy, and `/status` shows *degraded* |
| Patients primary DB dies | Search and charts still work from the replicas (read-only). Registration fails. `patient_registration: degraded` |
| One patients replica dies | Nothing. Writes still commit (the primary waits for the other replica), reads use the replica that's left |
| Both patients replicas die | Patient registrations and edits **wait** until a replica is back (nothing is lost). Reads still work from the primary |
| Kafka down | All writes work and events queue up in the outboxes, then drain when Kafka is back |
| Identity down | No new logins. People already logged in keep working (cached public keys) |
| Redis down | Nothing visible. The access check uses the database |
| Allergy feed stale | Medication is *degraded*. Prescribing needs an override reason |
| Everything down | Ward **downtime PDFs** (every 15 min, per ward: beds, allergies in red, medication with the last dose, vitals) in S3 and a folder synced to ward PCs |

`GET /status` on the gateway shows each feature (login, charting, prescribing, ...) as `ok`, `degraded` or `down`. A frontend banner can use it directly.

## Observability

Every service exposes `/metrics` (RED + business metrics such as `patient_access_denied_total`, `outbox_unpublished_events`, `allergy_feed_age_seconds`, `beds{state}`, `live_connections`, `downtime_snapshot_age_seconds`). It also sends OTel traces to Tempo and JSON logs with `trace_id` to Loki, all collected by Alloy. Grafana runs on **:3030** with the *services*, *hospital* and *k6* dashboards, and alert rules are in `monitoring/prometheus/alerts.yml`.

## Running it

```bash
cp .env.example .env            # fill the secrets
docker compose up -d --build
./scripts/first-run.sh all      # migrations up/down/up + drift, first admin, end-to-end smoke
```

Development without Docker: `pnpm install && pnpm build`, then `pnpm dev:<app>` (watch mode).

## Load and failure tests

- `docker compose --profile load run --rm k6` runs a **45 min** test (`K6_DURATION` changes it). Doctors, nurses, reception, lab and reports all work at the same time through the gateway, with thresholds on p95/p99, 5xx, and duplicate doses (must be 0). Reports go to `load-tests/results/` and live metrics to Prometheus.
- The **maternity** scenario (added with births, 1 every 10 s) runs a whole labor: delivery bed, in labor, birth into a cot, the delivery nurse opens the baby's chart through her first-hour access, Apgar, the mother to maternity, both discharged. Its thresholds: every birth saga finishes (`births_registered{result:not_ready}` = 0), p95 under 5 s, and the delivery nurse is never denied the baby's chart (`newborn_chart_denied` = 0). First run (2026-11-26, short 6 min run with every other scenario at full rate): 21 births, **all 21 ready**, saga ready in p95 **974 ms**, `birth_register` p95 79 ms, 0 denied charts, 0 failed checks out of 10,369, every threshold passed.
- `./scripts/chaos.sh kill-copy clinical | kill-patients-primary | kill-patients-replica | stop-kafka | stop-identity | stop-redis` runs **during** the load test. Each one breaks something, watches `/status` and Prometheus, then repairs it. The expected result is written at the top of the script.

When you're done: `docker compose down -v --rmi all`.

### Load test results (k6, 2026-11-20)

One full 45 min run on a laptop (whole stack in Docker Compose: 2 copies of most services, Postgres + PgBouncer, Kafka, Redis, Floci, the monitoring stack). **Every threshold passed**: 0 server errors, 0 duplicate doses, every feature on `/status` still ok after the load.

**Who was working at the same time** (arrival rate, 3 min ramp up, steady, 2 min ramp down):

| Scenario | Rate | What one iteration does |
|---|---|---|
| doctor | 3/s | opens a chart (7 reads), sometimes a whole visit (note + sign, diagnosis, lab order, prescription, finish), an admission or a discharge (saga) |
| nurse | 4/s | vitals round on a patient with an open visit, gives a dose and retries the same tap (must not create a second dose) |
| reception | 3/s | patient search, registration, free slots, booking an appointment |
| lab | 1/s | worklist, sample collection, results (some critical, to trigger alerts) |
| reports | 0.2/s | occupancy, admissions and diagnoses reports from the reporting read model |

**Results:**

| | Result | Threshold |
|---|---|---|
| Requests | 125,521 (45.6 req/s), 28,552 iterations | |
| Checks passed | 99.99% (115,700 ok, 2 failed*) | |
| HTTP failures (`http_req_failed`) | 0.00% (4 of 125,521) | < 1% ✓ |
| 5xx / no answer (`server_errors`) | **0** | < 0.5% ✓ |
| Latency, all requests | p95 **35 ms**, p99 112 ms, median 9.6 ms | p95 < 800 ms, p99 < 2 s ✓ |
| Open a patient chart (7 reads) | p95 **193 ms**, p99 1.12 s, median 64 ms | p95 < 2 s ✓ |
| `patient_get` / `patient_search` | p95 33 ms / 35 ms | < 300 ms / < 500 ms ✓ |
| `prescribe` (with the allergy checks) | p95 36 ms | < 1 s ✓ |
| `auth_login` (argon2id) | p95 183 ms | < 1 s ✓ |
| Duplicate doses from retried taps | **0** (3,794 doses recorded) | must be 0 ✓ |
| Features not ok on `/status` after the load | **0** | must be 0 ✓ |
| Admissions / appointments / critical lab results | 126 / 2,743 / 8 | |

\* The 2 failed checks were `vitals: 201` getting `409 encounter_closed`: the doctor finished the visit between the nurse opening the list and saving the vitals. That's a real race and the right answer, so the nurse scenario now treats it as expected.

**What the graphs show:**
- The slowest moments were in the **first ~10 minutes**: chart open p99 reached ~6 s and a few server routes 1-4 s while every test user logged in at the start (argon2id is CPU heavy on purpose, logins peak in the hospital dashboard), every service warmed up, and the per-patient key cache (DEKs from KMS) was still cold. After that, everything stays flat under 100 ms.
- The ward's 120 beds were **full by ~08:25**, so after that admissions only happen when a discharge (saga) frees a bed. That's why the admissions graph has a gap in the middle.
- Prescriptions stopped by the safety checks: 0 (every block was a `duplicate_therapy` **warning**, acknowledged). Before the fix, k6 counted "medication hasn't seen the new visit yet" (Kafka lag of a few ms) as a block; it now retries that case like a real screen would.
- Outbox: there are never more than ~40 events waiting, the oldest is usually under 1 s, and Kafka consumers keep up (~50 events/s, mostly audit).

**k6 dashboard** (`fh-k6`): load, latency per endpoint, chart open time, and the hospital's own counters

![k6 dashboard](docs/screenshots/grafana-k6.png)

**Services dashboard** (`fh-services`): copies up, req/s, p95 per service and route, outbox, events consumed. The 5xx and handler-error panels are empty because there were none.

![services dashboard](docs/screenshots/grafana-services.png)

**Hospital dashboard** (`fh-hospital`): beds, allergy data age, critical results escalation, prescribing, doses, discharges, emails, logins. Email intake and OCR are empty because the load test doesn't send emails.

![hospital dashboard](docs/screenshots/grafana-hospital.png)

**k6 summary** (end of the run, as printed; the HTML/JSON reports are in `load-tests/results/`):

```
     ✓ my patients: 200
     ✓ login ok
     ✓ visitor: 200
     ✓ occupancy: 200
     ✓ admissions report: 200
     ✓ diagnoses report: 200
     ✓ register: 201/409
     █ setup
       ✓ login ok
     █ vitals round
       ✓ login ok
       ✓ encounters: 200
       ✗ vitals: 201
        ↳  99% — ✓ 1914 / ✗ 2
     █ search
       ✓ login ok
       ✓ search: 200
     █ open chart
       ✓ login ok
       ✓ chart read: 200
     █ book
       ✓ free slots: 200
     █ give dose
       ✓ prescriptions: 200
       ✓ dose retry is idempotent: 200/201
     █ collect
       ✓ login ok
       ✓ worklist: 200
       ✓ collect: 200/201/409
     █ results
       ✓ worklist: 200
       ✓ results: 200/201/409
     █ visit
       ✓ encounter start: 201
       ✓ note: 201
       ✓ note sign: 200
       ✓ diagnosis: 201
       ✓ finish: 200/201
       ✓ lab order: 201
       ✓ login ok
     █ admit
       ✓ bed board: 200
       ✓ inpatient encounter: 201
     █ discharge
       ✓ admissions list: 200
       ✓ discharge: 202/409
     admissions_attempted...........: 126    0.045796/s
     appointments_attempted.........: 2743   0.996974/s
   ✓ chart_open_duration............: avg=113.76ms med=64ms    p(90)=134ms    p(95)=193ms    p(99)=1.12s    max=8.01s   
   ✓ checks.........................: 99.99% ✓ 115700    ✗ 2     
     critical_results_entered.......: 8      0.002908/s
     data_received..................: 240 MB 87 kB/s
     data_sent......................: 74 MB  27 kB/s
     doses_recorded.................: 3794   1.378972/s
     ✓ { result:DUPLICATE }.........: 0      0/s
     dropped_iterations.............: 7      0.002544/s
   ✓ features_not_ok_after_load.....: 0      min=0       max=0   
     group_duration.................: avg=66.18ms  med=22.79ms p(90)=87.9ms   p(95)=176.04ms p(99)=633.3ms  max=8.01s   
     http_req_blocked...............: avg=33.58µs  med=5.89µs  p(90)=16.84µs  p(95)=215.65µs p(99)=319.36µs max=27.53ms 
     http_req_connecting............: avg=20.55µs  med=0s      p(90)=0s       p(95)=151.29µs p(99)=223.9µs  max=27.43ms 
   ✓ http_req_duration..............: avg=18.73ms  med=9.64ms  p(90)=23.39ms  p(95)=35.43ms  p(99)=112.45ms max=6.57s   
       { expected_response:true }...: avg=18.73ms  med=9.64ms  p(90)=23.39ms  p(95)=35.43ms  p(99)=112.45ms max=6.57s   
     ✓ { name:auth_login }..........: avg=109.05ms med=33.72ms p(90)=95.29ms  p(95)=182.67ms p(99)=2.19s    max=5.05s   
     ✓ { name:patient_get }.........: avg=24.57ms  med=9.34ms  p(90)=21.19ms  p(95)=33.45ms  p(99)=225.67ms max=6.57s   
     ✓ { name:patient_search }......: avg=28.94ms  med=10.92ms p(90)=21.96ms  p(95)=35.15ms  p(99)=344.69ms max=5.9s    
     ✓ { name:prescribe }...........: avg=15.26ms  med=11.5ms  p(90)=24.02ms  p(95)=35.92ms  p(99)=79.84ms  max=687.33ms
   ✓ http_req_failed................: 0.00%  ✓ 4         ✗ 125517
     http_req_receiving.............: avg=139.68µs med=106.6µs p(90)=174.87µs p(95)=243.14µs p(99)=837.03µs max=34.32ms 
     http_req_sending...............: avg=25.21µs  med=20.35µs p(90)=33.38µs  p(95)=40.76µs  p(99)=70.13µs  max=6.01ms  
     http_req_tls_handshaking.......: avg=0s       med=0s      p(90)=0s       p(95)=0s       p(99)=0s       max=0s      
     http_req_waiting...............: avg=18.57ms  med=9.51ms  p(90)=23.15ms  p(95)=35.03ms  p(99)=112.07ms max=6.57s   
     http_reqs......................: 125521 45.622006/s
     iteration_duration.............: avg=103.03ms med=43.56ms p(90)=141.64ms p(95)=607.19ms p(99)=946.99ms max=8.63s   
     iterations.....................: 28552  10.377542/s
   ✓ server_errors..................: 0.00%  ✓ 0         ✗ 121192
     vus............................: 0      min=0       max=64  
     vus_max........................: 79     min=47      max=79
```

## Repo layout

```
apps/      gateway identity audit patients clinical medication documents admissions reporting live
libs/      auth access crypto db events contracts health http metrics telemetry audit-client
docs/      plan.md microservices.md database.md
monitoring/ load-tests/ scripts/ docker/
```
