import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { AuditPublisher } from '@hospital/audit-client';
import type { RequestMeta } from '@hospital/audit-client';
import { APPOINTMENT_CHANGED, APPOINTMENTS_TOPIC } from '@hospital/contracts';
import type { AppointmentChanged, AuthUser } from '@hospital/contracts';
import { exclusionViolation } from '@hospital/db';
import { OutboxService } from '@hospital/events';
import {
  Appointment,
  DoctorAvailability,
  HOSPITAL_TIME_ZONE,
  KnownPatient,
  StaffCopy,
  VISIT_TYPES,
} from '../database/entities/appointment.entities.js';
import type {
  AppointmentStatus,
  VisitType,
} from '../database/entities/appointment.entities.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
const date = z.iso.date();
const MAX_RANGE_DAYS = 31;

export const AvailabilityBody = z
  .object({
    weekday: z.number().int().min(1).max(7),
    startTime: time,
    endTime: time,
    slotMinutes: z.number().int().min(5).max(240),
    validFrom: date,
    validTo: date.nullable().default(null),
  })
  .refine((b) => b.endTime > b.startTime, {
    path: ['endTime'],
    message: 'must be after startTime',
  })
  .refine((b) => !b.validTo || b.validTo >= b.validFrom, {
    path: ['validTo'],
    message: 'before validFrom',
  });
export type AvailabilityBody = z.infer<typeof AvailabilityBody>;

export const RangeQuery = z
  .object({ from: date, to: date })
  .refine((q) => q.to >= q.from, 'to before from')
  .refine(
    (q) =>
      (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= MAX_RANGE_DAYS,
    `at most ${MAX_RANGE_DAYS} days`,
  );
export type RangeQuery = z.infer<typeof RangeQuery>;

export const BookBody = z.object({
  patientId: z.uuid(),
  doctorId: z.uuid(),
  startsAt: z.coerce.date(),
  visitType: z.enum(VISIT_TYPES),
});
export type BookBody = z.infer<typeof BookBody>;

export const CancelBody = z.object({
  reason: z.string().trim().min(3).max(200),
});
export type CancelBody = z.infer<typeof CancelBody>;

/**
 * Free slots of a doctor between two dates: working hours cut into slots, minus booked
 * appointments, only in the future. One SQL statement; local time -> UTC with AT TIME ZONE, so
 * daylight saving days are right.
 */
const FREE_SLOTS_SQL = `
  WITH days AS (
    SELECT d::date AS day FROM generate_series($2::date, $3::date, interval '1 day') d
  ), windows AS (
    SELECT a.slot_minutes,
           (days.day + a.start_time) AT TIME ZONE '${HOSPITAL_TIME_ZONE}' AS w_start,
           (days.day + a.end_time) AT TIME ZONE '${HOSPITAL_TIME_ZONE}' AS w_end
      FROM days
      JOIN doctor_availability a
        ON a.doctor_id = $1
       AND a.weekday = extract(isodow FROM days.day)
       AND days.day >= a.valid_from
       AND (a.valid_to IS NULL OR days.day <= a.valid_to)
  ), slots AS (
    SELECT s AS starts_at, s + make_interval(mins => w.slot_minutes) AS ends_at
      FROM windows w,
           generate_series(w.w_start, w.w_end - make_interval(mins => w.slot_minutes),
                           make_interval(mins => w.slot_minutes)) s
  )
  SELECT DISTINCT starts_at, ends_at FROM slots
   WHERE starts_at > now()
     AND NOT EXISTS (
       SELECT 1 FROM appointments ap
        WHERE ap.doctor_id = $1 AND ap.status = 'booked'
          AND tstzrange(ap.starts_at, ap.ends_at, '[)') && tstzrange(slots.starts_at, slots.ends_at, '[)'))
   ORDER BY starts_at
   LIMIT 1000`;

/** One row of a doctor's day list (ids only: names come from the patients service). */
export interface ScheduleRow {
  id: string;
  patientId: string;
  startsAt: Date;
  endsAt: Date;
  visitType: VisitType;
  status: AppointmentStatus;
}

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly outbox: OutboxService,
    private readonly audit: AuditPublisher,
  ) {}

  // ---------- working hours ----------

  /** Admin, or the doctor for themself. A window may not overlap another of the same day. */
  async addAvailability(
    doctorId: string,
    input: AvailabilityBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    this.requireSelfOrAdmin(actor, doctorId);
    return this.dataSource.transaction(async (m) => {
      await this.requireActiveDoctor(m, doctorId);
      // serialize changes to one doctor's hours, then check overlaps
      await m.query(
        `SELECT pg_advisory_xact_lock(hashtext('availability:' || $1))`,
        [doctorId],
      );
      const [overlap] = (await m.query(
        `SELECT id FROM doctor_availability
          WHERE doctor_id = $1 AND weekday = $2
            AND start_time < $4::time AND end_time > $3::time
            AND daterange(valid_from, valid_to, '[]') && daterange($5::date, $6::date, '[]')`,
        [
          doctorId,
          input.weekday,
          input.startTime,
          input.endTime,
          input.validFrom,
          input.validTo,
        ],
      )) as { id: string }[];
      if (overlap)
        throw new ConflictException({
          error: 'overlaps_existing_hours',
          availabilityId: overlap.id,
        });
      const { identifiers } = await m.insert(DoctorAvailability, {
        doctorId,
        ...input,
        createdBy: actor.id,
      });
      await this.audit.record(m, meta, {
        action: 'create',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_availability',
        entityId: identifiers[0].id as string,
      });
      return m.findOneByOrFail(DoctorAvailability, {
        id: identifiers[0].id as string,
      });
    });
  }

  listAvailability(doctorId: string) {
    return this.dataSource.getRepository(DoctorAvailability).find({
      where: { doctorId },
      order: { weekday: 'ASC', startTime: 'ASC' },
    });
  }

  /** Booked appointments stay: removing hours only stops NEW bookings in them. */
  async removeAvailability(
    doctorId: string,
    availabilityId: string,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    this.requireSelfOrAdmin(actor, doctorId);
    await this.dataSource.transaction(async (m) => {
      const res = await m.delete(DoctorAvailability, {
        id: availabilityId,
        doctorId,
      });
      if (!res.affected)
        throw new NotFoundException({ error: 'availability_not_found' });
      await this.audit.record(m, meta, {
        action: 'delete',
        actorId: actor.id,
        actorRole: actor.role,
        entityType: 'doctor_availability',
        entityId: availabilityId,
      });
    });
  }

  async freeSlots(doctorId: string, range: RangeQuery) {
    const rows = (await this.dataSource.query(FREE_SLOTS_SQL, [
      doctorId,
      range.from,
      range.to,
    ])) as {
      starts_at: Date;
      ends_at: Date;
    }[];
    return {
      doctorId,
      timeZone: HOSPITAL_TIME_ZONE,
      slots: rows.map((r) => ({ startsAt: r.starts_at, endsAt: r.ends_at })),
    };
  }

  // ---------- appointments ----------

  /**
   * Book exactly one of the doctor's free slots. Patient must exist, doctor must be an active
   * doctor. Two people booking the same slot at the same moment: the EXCLUDE constraint lets
   * one in, the other gets 409 slot_taken. Same for a patient double-booked across doctors.
   */
  async book(input: BookBody, actor: AuthUser, meta: RequestMeta) {
    try {
      return await this.dataSource.transaction(async (m) => {
        if (!(await m.existsBy(KnownPatient, { patientId: input.patientId }))) {
          throw new BadRequestException({
            error: 'unknown_patient',
            hint: 'if just registered, retry in a few seconds',
          });
        }
        await this.requireActiveDoctor(m, input.doctorId);
        const day = this.localDate(input.startsAt);
        const slots = (await m.query(FREE_SLOTS_SQL, [
          input.doctorId,
          day,
          day,
        ])) as { starts_at: Date; ends_at: Date }[];
        const slot = slots.find(
          (s) => new Date(s.starts_at).getTime() === input.startsAt.getTime(),
        );
        if (!slot)
          throw new ConflictException({
            error: 'not_a_free_slot',
            hint: 'pick one from free-slots',
          });

        const { identifiers } = await m.insert(Appointment, {
          patientId: input.patientId,
          doctorId: input.doctorId,
          startsAt: slot.starts_at,
          endsAt: slot.ends_at,
          visitType: input.visitType,
          bookedBy: actor.id,
        });
        const appointment = await m.findOneByOrFail(Appointment, {
          id: identifiers[0].id as string,
        });
        await this.publish(m, appointment);
        await this.record(m, meta, actor, 'book', appointment);
        return appointment;
      });
    } catch (error) {
      const c = exclusionViolation(error);
      if (c === 'EXC_appointments_doctor_no_overlap')
        throw new ConflictException({ error: 'slot_taken' });
      if (c === 'EXC_appointments_patient_no_overlap') {
        throw new ConflictException({
          error: 'patient_has_another_appointment_at_that_time',
        });
      }
      throw error;
    }
  }

  async cancel(
    appointmentId: string,
    input: CancelBody,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.changeStatus(appointmentId, actor, meta, 'cancel', (a) => {
      if (a.status !== 'booked')
        throw new ConflictException({ error: 'not_booked', status: a.status });
      return {
        status: 'cancelled',
        cancelledBy: actor.id,
        cancelledAt: () => 'now()',
        cancelReason: input.reason,
      };
    });
  }

  /** After the start time: the patient came (completed) or didn't (no_show). */
  async close(
    appointmentId: string,
    outcome: 'completed' | 'no_show',
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    return this.changeStatus(appointmentId, actor, meta, outcome, (a) => {
      if (a.status !== 'booked')
        throw new ConflictException({ error: 'not_booked', status: a.status });
      if (a.startsAt > new Date())
        throw new ConflictException({ error: 'not_started_yet' });
      return { status: outcome };
    });
  }

  /** A doctor's appointments between two dates (their day list, or reception's view). */
  doctorSchedule(doctorId: string, range: RangeQuery) {
    return this.dataSource.query(
      `SELECT id, patient_id AS "patientId", starts_at AS "startsAt", ends_at AS "endsAt",
              visit_type AS "visitType", status
         FROM appointments
        WHERE doctor_id = $1
          AND starts_at >= ($2::date)::timestamp AT TIME ZONE '${HOSPITAL_TIME_ZONE}'
          AND starts_at < ($3::date + 1)::timestamp AT TIME ZONE '${HOSPITAL_TIME_ZONE}'
        ORDER BY starts_at
        LIMIT 1000`,
      [doctorId, range.from, range.to],
    ) as Promise<ScheduleRow[]>;
  }

  patientAppointments(patientId: string) {
    return this.dataSource
      .getRepository(Appointment)
      .find({ where: { patientId }, order: { startsAt: 'DESC' }, take: 200 });
  }

  async get(appointmentId: string) {
    const a = await this.dataSource
      .getRepository(Appointment)
      .findOneBy({ id: appointmentId });
    if (!a) throw new NotFoundException({ error: 'appointment_not_found' });
    return a;
  }

  // ---------- helpers ----------

  private async changeStatus(
    appointmentId: string,
    actor: AuthUser,
    meta: RequestMeta,
    action: string,
    decide: (a: Appointment) => Record<string, unknown>,
  ) {
    return this.dataSource.transaction(async (m) => {
      const a = await m.findOne(Appointment, {
        where: { id: appointmentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!a) throw new NotFoundException({ error: 'appointment_not_found' });
      const set = decide(a);
      await m
        .createQueryBuilder()
        .update(Appointment)
        .set(set)
        .where({ id: a.id })
        .execute();
      const saved = await m.findOneByOrFail(Appointment, { id: a.id });
      await this.publish(m, saved);
      await this.record(m, meta, actor, action, saved);
      return saved;
    });
  }

  private requireSelfOrAdmin(actor: AuthUser, doctorId: string) {
    if (actor.role !== 'admin' && actor.id !== doctorId) {
      throw new ForbiddenException({ error: 'only_the_doctor_or_admin' });
    }
  }

  private async requireActiveDoctor(m: EntityManager, doctorId: string) {
    const staff = await m.findOneBy(StaffCopy, { staffId: doctorId });
    if (!staff || staff.role !== 'doctor' || !staff.isActive) {
      throw new BadRequestException({ error: 'not_an_active_doctor' });
    }
  }

  /** The hospital-local calendar day of an instant (what the free-slot query works on). */
  private localDate(at: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: HOSPITAL_TIME_ZONE,
    }).format(at); // YYYY-MM-DD
  }

  private publish(m: EntityManager, a: Appointment) {
    const payload: AppointmentChanged = {
      appointmentId: a.id,
      patientId: a.patientId,
      doctorId: a.doctorId,
      startsAt: new Date(a.startsAt).toISOString(),
      endsAt: new Date(a.endsAt).toISOString(),
      visitType: a.visitType,
      status: a.status,
      version: a.version,
    };
    return this.outbox.add(m, {
      topic: APPOINTMENTS_TOPIC,
      key: a.id,
      type: APPOINTMENT_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  private record(
    m: EntityManager,
    meta: RequestMeta,
    actor: AuthUser,
    action: string,
    a: Appointment,
  ) {
    return this.audit.record(m, meta, {
      action,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'appointment',
      entityId: a.id,
      patientId: a.patientId,
      metadata: { doctorId: a.doctorId, startsAt: a.startsAt },
    });
  }
}
