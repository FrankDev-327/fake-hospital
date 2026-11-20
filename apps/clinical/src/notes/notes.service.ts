import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets, DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser, StaffRole } from '@hospital/contracts';
import { uniqueViolation, uuidv7 } from '@hospital/db';
import type { RecordKey } from '@hospital/crypto';
import { ChartKeys, FIELDS } from '../common/chart-keys.js';
import {
  ClinicalNote,
  NOTE_TYPES,
} from '../database/entities/clinical-note.entity.js';
import type { NoteType } from '../database/entities/clinical-note.entity.js';
import { EncountersService } from '../encounters/encounters.service.js';

const body = z.string().trim().min(1).max(20_000);
// reasons are plain text (audit/lists): short, no clinical detail
const reason = z.string().trim().min(3).max(200);

export const CreateNoteBody = z.object({ type: z.enum(NOTE_TYPES), body });
export type CreateNoteBody = z.infer<typeof CreateNoteBody>;
export const EditNoteBody = z.object({
  body,
  version: z.number().int().min(1),
});
export type EditNoteBody = z.infer<typeof EditNoteBody>;
export const AmendNoteBody = z.object({ body, reason });
export type AmendNoteBody = z.infer<typeof AmendNoteBody>;
export const VoidNoteBody = z.object({ reason });
export type VoidNoteBody = z.infer<typeof VoidNoteBody>;

/** Which note types each role writes. */
const TYPES_BY_ROLE: Partial<Record<StaffRole, readonly NoteType[]>> = {
  doctor: ['soap', 'procedure', 'discharge'],
  nurse: ['nursing'],
};

const LIST_LIMIT = 100;

/**
 * Lifecycle: draft -> signed -> (amended | entered_in_error).
 *   - only the author sees, edits, discards and signs their draft
 *   - signing is final; the database trigger refuses any later change to the text
 *   - a correction is a NEW note (amendment) pointing at the signed one; when the amendment
 *     is signed, the original becomes "amended" (still readable, never deleted)
 *   - a note on the wrong patient is marked entered_in_error with a reason, not deleted
 */
@Injectable()
export class NotesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
    private readonly encounters: EncountersService,
    private readonly audit: AuditPublisher,
  ) {}

  /** New draft in an OPEN encounter. */
  async create(
    patientId: string,
    encounterId: string,
    input: CreateNoteBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    this.requireTypeAllowed(actor, input.type);
    return this.dataSource.transaction(async (m) => {
      await this.encounters.lockOpen(m, patientId, encounterId);
      const key = await this.keys.forWrite(m, patientId);
      const id = uuidv7();
      await m.insert(ClinicalNote, {
        id,
        encounterId,
        patientId,
        authorId: actor.id,
        type: input.type,
        bodyEnc: this.keys.seal(key, FIELDS.noteBody, id, input.body),
      });
      await this.record(m, meta, actor, 'create', id, patientId, {
        type: input.type,
      });
      return this.toView(await m.findOneByOrFail(ClinicalNote, { id }), key);
    });
  }

  async edit(
    patientId: string,
    noteId: string,
    input: EditNoteBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const note = await this.lockOwnDraft(m, patientId, noteId, actor);
      if (note.version !== input.version) {
        throw new ConflictException({
          error: 'stale_version',
          currentVersion: note.version,
        });
      }
      const key = await this.keys.forWrite(m, patientId);
      note.bodyEnc = this.keys.seal(key, FIELDS.noteBody, note.id, input.body);
      const saved = await m.save(note);
      await this.record(m, meta, actor, 'update', note.id, patientId);
      return this.toView(saved, key);
    });
  }

  /** A draft the author doesn't want: removed (allowed by the trigger only for drafts). */
  async discard(
    patientId: string,
    noteId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    await this.dataSource.transaction(async (m) => {
      await this.lockOwnDraft(m, patientId, noteId, actor);
      await m.delete(ClinicalNote, { id: noteId });
      await this.record(m, meta, actor, 'discard_draft', noteId, patientId);
    });
  }

  async sign(
    patientId: string,
    noteId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const note = await this.lockOwnDraft(m, patientId, noteId, actor);
      if (note.amendsId) {
        // the corrected note becomes "amended" in the same transaction
        const original = await m.findOne(ClinicalNote, {
          where: { id: note.amendsId, patientId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!original || original.status !== 'signed') {
          throw new ConflictException({
            error: 'original_not_signed',
            status: original?.status,
          });
        }
        await this.setStatus(m, original.id, 'amended');
      }
      await m
        .createQueryBuilder()
        .update(ClinicalNote)
        .set({ status: 'signed', signedAt: () => 'now()' })
        .where({ id: note.id })
        .execute();
      await this.record(
        m,
        meta,
        actor,
        'sign',
        note.id,
        patientId,
        note.amendsId ? { amends: note.amendsId } : null,
      );
      return this.toView(
        await m.findOneByOrFail(ClinicalNote, { id: note.id }),
        await this.keys.forRead(patientId, m),
      );
    });
  }

  /**
   * Starts a correction of a signed note: a new DRAFT linked to it, same encounter and type.
   * Allowed after the encounter is finished (corrections come later). One amendment per note
   * (unique amends_id): amend the amendment if needed.
   */
  async amend(
    patientId: string,
    noteId: string,
    input: AmendNoteBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const original = await m.findOne(ClinicalNote, {
          where: { id: noteId, patientId },
          lock: { mode: 'pessimistic_write' },
        });
        if (
          !original ||
          (original.status === 'draft' && original.authorId !== actor.id)
        ) {
          throw new NotFoundException({ error: 'note_not_found' });
        }
        if (original.status !== 'signed') {
          throw new ConflictException({
            error: 'only_signed_notes_can_be_amended',
            status: original.status,
          });
        }
        this.requireTypeAllowed(actor, original.type);
        const key = await this.keys.forWrite(m, patientId);
        const id = uuidv7();
        await m.insert(ClinicalNote, {
          id,
          encounterId: original.encounterId,
          patientId,
          authorId: actor.id,
          type: original.type,
          bodyEnc: this.keys.seal(key, FIELDS.noteBody, id, input.body),
          amendsId: original.id,
          amendReason: input.reason,
        });
        await this.record(m, meta, actor, 'create_amendment', id, patientId, {
          amends: original.id,
        });
        return this.toView(await m.findOneByOrFail(ClinicalNote, { id }), key);
      });
    } catch (error) {
      if (uniqueViolation(error) === 'UQ_clinical_notes_amends_id') {
        throw new ConflictException({ error: 'amendment_already_exists' });
      }
      throw error;
    }
  }

  /** Marks the author's own signed note as entered in error (e.g. wrong patient). */
  async void(
    patientId: string,
    noteId: string,
    input: VoidNoteBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.dataSource.transaction(async (m) => {
      const note = await m.findOne(ClinicalNote, {
        where: { id: noteId, patientId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!note || (note.status === 'draft' && note.authorId !== actor.id)) {
        throw new NotFoundException({ error: 'note_not_found' });
      }
      if (note.status !== 'signed') {
        throw new ConflictException({
          error: 'only_signed_notes_can_be_voided',
          status: note.status,
        });
      }
      if (note.authorId !== actor.id)
        throw new ForbiddenException({ error: 'only_the_author_can_void' });
      await this.setStatus(m, note.id, 'entered_in_error', input.reason);
      await this.record(m, meta, actor, 'void', note.id, patientId);
      return this.toView(
        await m.findOneByOrFail(ClinicalNote, { id: note.id }),
        await this.keys.forRead(patientId, m),
      );
    });
  }

  /** Signed/amended/voided notes of the patient, plus the caller's own drafts. */
  async list(
    patientId: string,
    encounterId: string | undefined,
    actor: AuthUser,
  ) {
    const qb = this.dataSource
      .getRepository(ClinicalNote)
      .createQueryBuilder('n')
      .where('n.patient_id = :patientId', { patientId })
      .andWhere(
        new Brackets((w) =>
          w
            .where(`n.status <> 'draft'`)
            .orWhere('n.author_id = :actorId', { actorId: actor.id }),
        ),
      )
      .orderBy('n.created_at', 'DESC')
      .take(LIST_LIMIT);
    if (encounterId)
      qb.andWhere('n.encounter_id = :encounterId', { encounterId });
    const notes = await qb.getMany();
    const key = notes.length ? await this.keys.forRead(patientId) : null;
    return { items: notes.map((n) => this.toView(n, key)) };
  }

  // ---------- helpers ----------

  private requireTypeAllowed(actor: AuthUser, type: NoteType) {
    if (!TYPES_BY_ROLE[actor.role]?.includes(type)) {
      throw new ForbiddenException({
        error: 'note_type_not_allowed_for_role',
        type,
        role: actor.role,
      });
    }
  }

  /** Someone else's draft is invisible: 404, same as a note that doesn't exist. */
  private async lockOwnDraft(
    m: EntityManager,
    patientId: string,
    noteId: string,
    actor: AuthUser,
  ) {
    const note = await m.findOne(ClinicalNote, {
      where: { id: noteId, patientId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!note || (note.status === 'draft' && note.authorId !== actor.id)) {
      throw new NotFoundException({ error: 'note_not_found' });
    }
    if (note.status !== 'draft') {
      throw new ConflictException({
        error: 'note_is_signed',
        status: note.status,
        hint: 'amend it instead',
      });
    }
    return note;
  }

  private async setStatus(
    m: EntityManager,
    id: string,
    status: 'amended' | 'entered_in_error',
    errorReason?: string,
  ) {
    await m
      .createQueryBuilder()
      .update(ClinicalNote)
      .set({ status, ...(errorReason ? { errorReason } : {}) })
      .where({ id })
      .execute();
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    noteId: string,
    patientId: string,
    metadata: Record<string, unknown> | null = null,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'clinical_note',
      entityId: noteId,
      patientId,
      metadata,
    });
  }

  private toView(n: ClinicalNote, key: RecordKey | null) {
    return {
      id: n.id,
      encounterId: n.encounterId,
      authorId: n.authorId,
      type: n.type,
      status: n.status,
      body: this.keys.openOptional(key, FIELDS.noteBody, n.id, n.bodyEnc),
      amendsId: n.amendsId,
      amendReason: n.amendReason,
      errorReason: n.errorReason,
      signedAt: n.signedAt,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      version: n.version,
    };
  }
}
