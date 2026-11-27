import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { DataSource } from "typeorm";
import type { EntityManager } from "typeorm";
import { AccessService } from "@hospital/access";
import { AuditPublisher } from "@hospital/audit-client";
import type { RequestMeta } from "@hospital/audit-client";
import { PATIENT_REGISTERED, PATIENTS_TOPIC } from "@hospital/contracts";
import type {
  AuthUser,
  BirthRegisterPatientRequest,
  PatientRegistered,
} from "@hospital/contracts";
import { BlindIndex, FieldCrypto } from "@hospital/crypto";
import type { RecordKey } from "@hospital/crypto";
import { uniqueViolation } from "@hospital/db";
import { OutboxService } from "@hospital/events";
import { Patient } from "../database/entities/patient.entity.js";
import { PatientContact } from "../database/entities/patient-contact.entity.js";
import { PatientRelation } from "../database/entities/patient-relation.entity.js";
import { normalizeEmail, searchName } from "./normalize.js";
import type {
  AddContactBody,
  RegisterPatientBody,
  SearchPatientsQuery,
  UpdatePatientBody,
} from "./patients.schemas.js";
import { ReplicaReads } from "./replica-reads.js";

const SEARCH_LIMIT = 20;
const MINE_LIMIT = 300;

/** Encrypted field names = the AAD bound into each ciphertext. Never rename once data exists. */
const F = {
  dob: "patients.date_of_birth",
  bornAt: "patients.born_at",
  oib: "patients.oib",
  mbo: "patients.mbo",
  email: "patients.email",
  phone: "patients.phone",
  address: "patients.address",
  contactName: "patient_contacts.name",
  contactPhone: "patient_contacts.phone",
} as const;

/** Blind index purposes (each gets its own HMAC subkey). */
const H = {
  oib: "patients.oib",
  mbo: "patients.mbo",
  email: "patients.email",
} as const;

/** Row shape for summaries (search, "my patients"): only what a list shows. */
interface SummaryRow {
  id: string;
  mrn: string;
  first_name: string | null;
  last_name: string;
  sex: string;
  dek_enc: Buffer;
  date_of_birth_enc: Buffer;
}

@Injectable()
export class PatientsService {
  private readonly logger = new Logger(PatientsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reads: ReplicaReads,
    private readonly crypto: FieldCrypto,
    private readonly blind: BlindIndex,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
    private readonly access: AccessService,
  ) {}

  // ---------- register ----------

  /**
   * One transaction: patient row + patient.registered event + audit record.
   * The same OIB or MBO can't be registered twice (unique blind index): reception gets 409 with
   * the existing patient's id, to open that record instead of creating a duplicate.
   */
  async register(
    body: RegisterPatientBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const key = await this.crypto.newRecordKey();
    const row = {
      dekEnc: key.dekEnc,
      firstName: body.firstName,
      lastName: body.lastName,
      searchName: searchName(body.firstName, body.lastName),
      dateOfBirthEnc: this.crypto.encrypt(key, F.dob, body.dateOfBirth),
      sex: body.sex,
      oibEnc: this.crypto.encryptOptional(key, F.oib, body.oib),
      oibHash: this.blind.hashOptional(H.oib, body.oib),
      mboEnc: this.crypto.encryptOptional(key, F.mbo, body.mbo),
      mboHash: this.blind.hashOptional(H.mbo, body.mbo),
      emailEnc: this.crypto.encryptOptional(
        key,
        F.email,
        body.email && normalizeEmail(body.email),
      ),
      emailHash: this.blind.hashOptional(
        H.email,
        body.email && normalizeEmail(body.email),
      ),
      phoneEnc: this.crypto.encryptOptional(key, F.phone, body.phone),
      addressEnc: this.crypto.encryptOptional(key, F.address, body.address),
      bloodType: body.bloodType,
      createdBy: actor.id,
    };

    try {
      const patient = await this.dataSource.transaction(async (m) => {
        const { identifiers } = await m.insert(Patient, row);
        const saved = await m.findOneByOrFail(Patient, {
          id: identifiers[0].id as string,
        });
        await this.publishRegistered(m, saved, meta.requestId);
        await this.audit.record(m, meta, {
          action: "create",
          actorId: actor.id,
          actorRole: actor.role,
          entityType: "patient",
          entityId: saved.id,
          patientId: saved.id,
        });
        return saved;
      });
      return this.toView(patient, key);
    } catch (error) {
      const constraint = uniqueViolation(error);
      if (
        constraint === "UQ_patients_oib_hash" ||
        constraint === "UQ_patients_mbo_hash"
      ) {
        const existing = await this.dataSource.getRepository(Patient).findOne({
          where:
            constraint === "UQ_patients_oib_hash"
              ? { oibHash: row.oibHash! }
              : { mboHash: row.mboHash! },
          select: { id: true, mrn: true },
        });
        throw new ConflictException({
          error: "patient_already_registered",
          patientId: existing?.id,
          mrn: existing?.mrn,
        });
      }
      throw error;
    }
  }

  // ---------- read ----------

  /**
   * Reception/admin search (the controller allows only them). On a replica: a search can be a
   * few ms old. Results are summaries; opening one is a separate, audited GET.
   *   q:   fuzzy name search, word_similarity (pg_trgm, GIN index). "horvath ana" finds
   *        "Ana Horvat"; partial words work ("horv").
   *   oib / mbo: exact match through the blind index.
   */
  async search(query: SearchPatientsQuery) {
    const rows = await this.reads.run(async (m) => {
      if (query.oib || query.mbo) {
        const column = query.oib ? "oib_hash" : "mbo_hash";
        const hash = query.oib
          ? this.blind.hash(H.oib, query.oib)
          : this.blind.hash(H.mbo, query.mbo!);
        return (await m.query(
          `SELECT id, mrn, first_name, last_name, sex, dek_enc, date_of_birth_enc
             FROM patients WHERE ${column} = $1`,
          [hash],
        )) as SummaryRow[];
      }
      const term = searchName(query.q!);
      return (await m.query(
        `SELECT id, mrn, first_name, last_name, sex, dek_enc, date_of_birth_enc
           FROM patients
          WHERE $1 <% search_name
          ORDER BY word_similarity($1, search_name) DESC, last_name, id
          LIMIT $2`,
        [term, SEARCH_LIMIT],
      )) as SummaryRow[];
    });
    return { items: await this.toSummaries(rows) };
  }

  /** Doctor/nurse: the patients they may see right now (shared access rule). */
  async mine(user: AuthUser) {
    const scope = this.access.scope(user, "p.id", 2);
    if (!scope) return { items: [] };
    const rows = await this.reads.run(
      async (m) =>
        (await m.query(
          `SELECT p.id, p.mrn, p.first_name, p.last_name, p.sex, p.dek_enc, p.date_of_birth_enc
             FROM patients p
            WHERE ${scope.sql}
            ORDER BY p.last_name, p.first_name, p.id
            LIMIT $1`,
          [MINE_LIMIT, ...scope.params],
        )) as SummaryRow[],
    );
    return { items: await this.toSummaries(rows) };
  }

  /**
   * Full identity/contact details. Access was checked by the controller (PatientAccessPolicy).
   * Replica first; if the row isn't there yet (registered a moment ago, replica behind), the
   * primary. So a fresh registration never shows as "not found".
   */
  async get(patientId: string) {
    const patient =
      (await this.reads.run((m) => m.findOneBy(Patient, { id: patientId }))) ??
      (await this.reads.primary((m) =>
        m.findOneBy(Patient, { id: patientId }),
      ));
    if (!patient) throw new NotFoundException({ error: "patient_not_found" });
    return this.toView(patient, await this.crypto.recordKey(patient.dekEnc));
  }

  // ---------- update ----------

  /** Optimistic locking on version; audit lists WHICH fields changed, never their values. */
  async update(
    patientId: string,
    body: UpdatePatientBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const { version, ...changes } = body;
    try {
      const { patient, key } = await this.dataSource.transaction(async (m) => {
        const p = await m.findOne(Patient, {
          where: { id: patientId },
          lock: { mode: "pessimistic_write" },
        });
        if (!p) throw new NotFoundException({ error: "patient_not_found" });
        if (p.version !== version) {
          throw new ConflictException({
            error: "stale_version",
            currentVersion: p.version,
          });
        }
        const k = await this.crypto.recordKey(p.dekEnc);
        this.apply(p, changes, k);
        const saved = await m.save(p); // bumps version
        await this.audit.record(m, meta, {
          action: "update",
          actorId: actor.id,
          actorRole: actor.role,
          entityType: "patient",
          entityId: p.id,
          patientId: p.id,
          metadata: { fields: Object.keys(changes) },
        });
        return { patient: saved, key: k };
      });
      return this.toView(patient, key);
    } catch (error) {
      const constraint = uniqueViolation(error);
      if (constraint === "UQ_patients_oib_hash")
        throw new ConflictException({
          error: "oib_belongs_to_another_patient",
        });
      if (constraint === "UQ_patients_mbo_hash")
        throw new ConflictException({
          error: "mbo_belongs_to_another_patient",
        });
      throw error;
    }
  }

  // ---------- newborns (birth saga) ----------

  /**
   * Birth saga step, inside the consumer's transaction. The baby's record with the id admissions
   * made, no first name yet (parents may not have chosen one), the mother's last name until
   * they say otherwise, the exact birth time encrypted, and the link to the mother.
   * Idempotent: the record already there (a retried command) = done, nothing new.
   */
  async registerNewborn(
    m: EntityManager,
    r: BirthRegisterPatientRequest,
    requestId: string | null,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (await m.existsBy(Patient, { id: r.babyPatientId })) return { ok: true };
    const mother = await m.findOneBy(Patient, { id: r.motherPatientId });
    if (!mother) return { ok: false, reason: "mother_not_found" };

    const key = await this.crypto.newRecordKey();
    const bornAt = new Date(r.bornAt);
    await m.insert(Patient, {
      id: r.babyPatientId,
      dekEnc: key.dekEnc,
      firstName: null,
      lastName: mother.lastName,
      searchName: searchName(mother.lastName),
      dateOfBirthEnc: this.crypto.encrypt(key, F.dob, zagrebDate(bornAt)),
      bornAtEnc: this.crypto.encrypt(key, F.bornAt, bornAt.toISOString()),
      sex: r.sex,
      bloodType: null,
      createdBy: r.requestedBy,
    });
    await m.insert(PatientRelation, {
      patientId: r.babyPatientId,
      relatedPatientId: mother.id,
      kind: "mother",
      createdBy: r.requestedBy,
    });
    const baby = await m.findOneByOrFail(Patient, { id: r.babyPatientId });
    await this.publishRegistered(m, baby, requestId);
    await this.audit.record(
      m,
      { ip: null, userAgent: null, requestId },
      {
        action: "create",
        actorId: r.requestedBy,
        actorRole: null,
        entityType: "patient",
        entityId: baby.id,
        patientId: baby.id,
        metadata: {
          via: "birth",
          motherId: mother.id,
          birthOrder: r.birthOrder,
        },
      },
    );
    return { ok: true };
  }

  /**
   * The patient's family links, both ways: their mother, and the babies they are the mother of.
   * Id, MRN and name only (to show "Mother: Ana Horvat, MRN 1234"); opening one is the normal
   * GET with its own access check.
   */
  async relations(patientId: string) {
    const rows = (await this.dataSource.query(
      `SELECT 'mother' AS relation, p.id, p.mrn, p.first_name, p.last_name
         FROM patient_relations r JOIN patients p ON p.id = r.related_patient_id
        WHERE r.patient_id = $1 AND r.kind = 'mother'
       UNION ALL
       SELECT 'child', p.id, p.mrn, p.first_name, p.last_name
         FROM patient_relations r JOIN patients p ON p.id = r.patient_id
        WHERE r.related_patient_id = $1 AND r.kind = 'mother'
        ORDER BY relation, mrn`,
      [patientId],
    )) as {
      relation: "mother" | "child";
      id: string;
      mrn: string;
      first_name: string | null;
      last_name: string;
    }[];
    return {
      items: rows.map((r) => ({
        relation: r.relation,
        patientId: r.id,
        mrn: r.mrn,
        firstName: r.first_name,
        lastName: r.last_name,
      })),
    };
  }

  // ---------- contacts ----------

  async addContact(
    patientId: string,
    body: AddContactBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const p = await m.findOneBy(Patient, { id: patientId });
      if (!p) throw new NotFoundException({ error: "patient_not_found" });
      const key = await this.crypto.recordKey(p.dekEnc);
      const { identifiers } = await m.insert(PatientContact, {
        patientId,
        relationship: body.relationship,
        nameEnc: this.crypto.encrypt(key, F.contactName, body.name),
        phoneEnc: this.crypto.encrypt(key, F.contactPhone, body.phone),
        createdBy: actor.id,
      });
      const contactId = identifiers[0].id as string;
      await this.audit.record(m, meta, {
        action: "create",
        actorId: actor.id,
        actorRole: actor.role,
        entityType: "patient_contact",
        entityId: contactId,
        patientId,
      });
      return {
        id: contactId,
        relationship: body.relationship,
        name: body.name,
        phone: body.phone,
      };
    });
  }

  async listContacts(patientId: string) {
    const p = await this.dataSource.getRepository(Patient).findOne({
      where: { id: patientId },
      select: { id: true, dekEnc: true },
    });
    if (!p) throw new NotFoundException({ error: "patient_not_found" });
    const key = await this.crypto.recordKey(p.dekEnc);
    const contacts = await this.dataSource
      .getRepository(PatientContact)
      .find({ where: { patientId }, order: { createdAt: "ASC" } });
    return {
      items: contacts.map((c) => ({
        id: c.id,
        relationship: c.relationship,
        name: this.crypto.decrypt(key, F.contactName, c.nameEnc),
        phone: this.crypto.decrypt(key, F.contactPhone, c.phoneEnc),
      })),
    };
  }

  // ---------- helpers ----------

  private apply(
    p: Patient,
    c: Omit<UpdatePatientBody, "version">,
    key: RecordKey,
  ) {
    if (c.firstName !== undefined) p.firstName = c.firstName;
    if (c.lastName !== undefined) p.lastName = c.lastName;
    if (c.firstName !== undefined || c.lastName !== undefined)
      p.searchName = searchName(p.firstName ?? "", p.lastName);
    if (c.dateOfBirth !== undefined)
      p.dateOfBirthEnc = this.crypto.encrypt(key, F.dob, c.dateOfBirth);
    if (c.sex !== undefined) p.sex = c.sex;
    if (c.oib !== undefined) {
      p.oibEnc = this.crypto.encryptOptional(key, F.oib, c.oib);
      p.oibHash = this.blind.hashOptional(H.oib, c.oib);
    }
    if (c.mbo !== undefined) {
      p.mboEnc = this.crypto.encryptOptional(key, F.mbo, c.mbo);
      p.mboHash = this.blind.hashOptional(H.mbo, c.mbo);
    }
    if (c.email !== undefined) {
      const email = c.email && normalizeEmail(c.email);
      p.emailEnc = this.crypto.encryptOptional(key, F.email, email);
      p.emailHash = this.blind.hashOptional(H.email, email);
    }
    if (c.phone !== undefined)
      p.phoneEnc = this.crypto.encryptOptional(key, F.phone, c.phone);
    if (c.address !== undefined)
      p.addressEnc = this.crypto.encryptOptional(key, F.address, c.address);
    if (c.bloodType !== undefined) p.bloodType = c.bloodType;
  }

  // ---------- internal routes (other services) ----------

  /** Appointment reminders: the patient's email address only. Field name 'patients.email'. */
  async contactEmail(patientId: string) {
    try {
      const p = await this.dataSource.getRepository(Patient).findOne({
        where: { id: patientId },
        select: { id: true, dekEnc: true, emailEnc: true },
      });
      if (!p) return { found: false, email: null };
      if (!p.emailEnc) return { found: true, email: null };
      const key = await this.crypto.recordKey(p.dekEnc);
      return {
        found: true,
        email: this.crypto.decrypt(key, "patients.email", p.emailEnc),
      };
    } catch (error) {
      // no patient data in logs: the method name and the error only
      this.logger.error(
        `contactEmail failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  /**
   * Email intake: how many patients use this address (blind index); if exactly one, its id and
   * the email_documents consent. Nothing else.
   */
  async matchSender(email: string) {
    try {
      const hash = this.blind.hash("patients.email", normalizeEmail(email));
      const rows = (await this.dataSource.query(
        `SELECT p.id,
                EXISTS (SELECT 1 FROM consents c
                         WHERE c.patient_id = p.id AND c.type = 'email_documents' AND c.revoked_at IS NULL) AS consent
           FROM patients p
          WHERE p.email_hash = $1
          LIMIT 5`,
        [hash],
      )) as { id: string; consent: boolean }[];
      if (rows.length !== 1) return { matches: rows.length };
      return {
        matches: 1,
        patientId: rows[0].id,
        emailDocumentsConsent: rows[0].consent,
      };
    } catch (error) {
      // no patient data in logs: the method name and the error only
      this.logger.error(
        `matchSender failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  /** Downtime snapshot: name, date of birth, MRN of the admitted patients. */
  async downtimeSummary(patientIds: string[]) {
    try {
      if (!patientIds.length) return [];
      const rows = await this.dataSource.getRepository(Patient).find({
        where: patientIds.map((id) => ({ id })),
        select: {
          id: true,
          mrn: true,
          firstName: true,
          lastName: true,
          dekEnc: true,
          dateOfBirthEnc: true,
        },
      });
      return Promise.all(
        rows.map(async (p) => ({
          patientId: p.id,
          mrn: p.mrn,
          firstName: p.firstName,
          lastName: p.lastName,
          dateOfBirth: this.crypto.decrypt(
            await this.crypto.recordKey(p.dekEnc),
            "patients.date_of_birth",
            p.dateOfBirthEnc,
          ),
        })),
      );
    } catch (error) {
      // no patient data in logs: the method name and the error only
      this.logger.error(
        `downtimeSummary failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  /**
   * Doctor's schedule (admissions, internal route): MRN and names only (plain text here, nothing
   * to decrypt), no date of birth, no OIB. Missing ids are left out. On a replica: a name a few
   * ms old is fine for a list. firstName is null for a newborn without a name yet.
   */
  async cards(patientIds: string[]) {
    try {
      const ids = [...new Set(patientIds)];
      if (!ids.length) return [];
      return this.reads.run(
        (m) =>
          m.query(
            `SELECT id AS "patientId", mrn, first_name AS "firstName", last_name AS "lastName"
               FROM patients
              WHERE id = ANY($1::uuid[])`,
            [ids],
          ) as Promise<
            {
              patientId: string;
              mrn: string;
              firstName: string | null;
              lastName: string;
            }[]
          >,
      );
    } catch (error) {
      // no patient data in logs: the method name and the error only
      this.logger.error(
        `cards failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      throw error;
    }
  }

  private publishRegistered(
    m: EntityManager,
    p: Patient,
    requestId: string | null,
  ) {
    const event: PatientRegistered = { patientId: p.id, mrn: p.mrn };
    return this.outbox.add(m, {
      topic: PATIENTS_TOPIC,
      key: p.id,
      type: PATIENT_REGISTERED,
      payload: event as unknown as Record<string, unknown>,
      requestId,
    });
  }

  /** Decrypts DOB for a list. Keys are unwrapped in parallel and cached (one KMS call per patient at most). */
  private async toSummaries(rows: SummaryRow[]) {
    return Promise.all(
      rows.map(async (r) => {
        const key = await this.crypto.recordKey(r.dek_enc);
        return {
          id: r.id,
          mrn: r.mrn,
          firstName: r.first_name,
          lastName: r.last_name,
          sex: r.sex,
          dateOfBirth: this.crypto.decrypt(key, F.dob, r.date_of_birth_enc),
        };
      }),
    );
  }

  /** The API shape: decrypted fields, never keys or blind index hashes. */
  private toView(p: Patient, key: RecordKey) {
    return {
      id: p.id,
      mrn: p.mrn,
      firstName: p.firstName,
      lastName: p.lastName,
      dateOfBirth: this.crypto.decrypt(key, F.dob, p.dateOfBirthEnc),
      /** Only for patients born here: exact time (hours of life). */
      bornAt: this.crypto.decryptOptional(key, F.bornAt, p.bornAtEnc),
      sex: p.sex,
      oib: this.crypto.decryptOptional(key, F.oib, p.oibEnc),
      mbo: this.crypto.decryptOptional(key, F.mbo, p.mboEnc),
      email: this.crypto.decryptOptional(key, F.email, p.emailEnc),
      phone: this.crypto.decryptOptional(key, F.phone, p.phoneEnc),
      address: this.crypto.decryptOptional(key, F.address, p.addressEnc),
      bloodType: p.bloodType,
      deceasedAt: p.deceasedAt,
      version: p.version,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }
}

/** The calendar date in Zagreb (a baby born at 00:30 local time is born "today", not yesterday in UTC). */
const zagrebDate = (d: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zagreb",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
