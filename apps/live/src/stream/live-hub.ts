import { Injectable } from '@nestjs/common';
import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import type { Response } from 'express';
import { AccessService } from '@hospital/access';
import {
  ACCESS_TOPIC,
  ADMISSIONS_TOPIC,
  ALLERGIES_TOPIC,
  APPOINTMENTS_TOPIC,
  BED_CHANGED,
  BEDS_TOPIC,
  BIRTHS_TOPIC,
  ENCOUNTERS_TOPIC,
  LAB_TOPIC,
  WARD_CHANGED,
  WARDS_TOPIC,
} from '@hospital/contracts';
import type { AuthUser } from '@hospital/contracts';
import { BroadcastConsumer } from '@hospital/events';
import type { EventEnvelope } from '@hospital/events';
import { counter, gauge } from '@hospital/metrics';

const HEARTBEAT_MS = 25_000;

const pushes = counter({
  name: 'live_pushes_total',
  help: 'Signals pushed to screens',
  labelNames: ['type'] as const,
});

interface Client {
  user: AuthUser;
  res: Response;
  /** patients on this screen (already access-checked when the stream opened) */
  patients: Set<string>;
  /** ward boards on this screen (roles that may see boards only) */
  wards: Set<string>;
}

/**
 * Pushes "something changed" signals to open screens (Server-Sent Events).
 *
 * A signal is { type, patientId?, id } and NOTHING else: no values, no names. The screen then
 * reloads through the normal API, which runs the access check and the read audit. So the live
 * channel never carries health data and never bypasses who-may-see-what.
 *
 * Who gets what:
 *   - patient events (visit, allergy, admission, lab): screens subscribed to that patient,
 *     re-checked against the access rule at push time (cached in Redis: cheap)
 *   - doctor_patient.changed / nurse_patient.changed: the doctor or nurse concerned ("your
 *     patient list changed"): a newborn appears on the delivery team's screens at once
 *   - delivery.changed: screens following the mother (labor started, baby born)
 *   - appointment.changed: the doctor concerned + every open reception screen
 *   - bed.changed (admit, move, discharge, cot) and ward.changed (bed in/out of service):
 *     { type: 'bed.changed', wardId } to screens following that ward's board. Ward id only:
 *     the board reloads and shows names only to those who may see them.
 */
@Injectable()
export class LiveHub implements OnModuleInit, OnApplicationShutdown {
  private readonly clients = new Set<Client>();
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(
    private readonly broadcast: BroadcastConsumer,
    private readonly access: AccessService,
  ) {}

  onModuleInit() {
    const clients = this.clients;
    gauge({
      name: 'live_connections',
      help: 'Open live-update connections on this copy',
      collect() {
        this.set(clients.size);
      },
    });
    this.broadcast.listen(
      [
        ENCOUNTERS_TOPIC,
        ALLERGIES_TOPIC,
        ADMISSIONS_TOPIC,
        LAB_TOPIC,
        ACCESS_TOPIC,
        APPOINTMENTS_TOPIC,
        BIRTHS_TOPIC,
        BEDS_TOPIC,
        WARDS_TOPIC,
      ],
      (event) => void this.route(event),
    );
    // comment lines keep proxies from closing an idle stream
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) c.res.write(`: ping\n\n`);
    }, HEARTBEAT_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.heartbeat);
    for (const c of this.clients) c.res.end();
  }

  add(client: Client) {
    this.clients.add(client);
    client.res.on('close', () => this.clients.delete(client));
  }

  private async route(event: EventEnvelope) {
    const p = event.payload as Record<string, unknown>;
    if (event.type === 'allergy_feed.heartbeat') return;

    if (event.type === 'doctor_patient.changed') {
      this.toUsers((c) => c.user.id === p.doctorId, {
        type: 'my_patients.changed',
      });
      return;
    }
    if (event.type === 'nurse_patient.changed') {
      this.toUsers((c) => c.user.id === p.nurseId, {
        type: 'my_patients.changed',
      });
      return;
    }
    if (event.type === BED_CHANGED || event.type === WARD_CHANGED) {
      const wardId = typeof p.wardId === 'string' ? p.wardId : null;
      if (wardId)
        this.toUsers((c) => c.wards.has(wardId), {
          type: BED_CHANGED,
          wardId,
        });
      return;
    }
    if (event.type === 'appointment.changed') {
      this.toUsers(
        (c) => c.user.id === p.doctorId || c.user.role === 'receptionist',
        {
          type: event.type,
          id: p.appointmentId,
        },
      );
      return;
    }
    const patientId = typeof p.patientId === 'string' ? p.patientId : null;
    if (!patientId) return;
    for (const c of this.clients) {
      if (!c.patients.has(patientId)) continue;
      // access may have ended since the stream opened
      if (!(await this.access.canSee(c.user, patientId))) continue;
      this.send(c, { type: event.type, patientId, id: this.entityId(p) });
    }
  }

  private toUsers(
    match: (c: Client) => boolean,
    data: Record<string, unknown>,
  ) {
    for (const c of this.clients) if (match(c)) this.send(c, data);
  }

  private send(c: Client, data: Record<string, unknown>) {
    c.res.write(`event: change\ndata: ${JSON.stringify(data)}\n\n`);
    pushes.inc({ type: String(data.type) });
  }

  /** The changed thing's id, whatever the event calls it. */
  private entityId(p: Record<string, unknown>): unknown {
    return (
      p.encounterId ??
      p.allergyId ??
      p.admissionId ??
      p.labResultId ??
      p.deliveryId ??
      null
    );
  }
}
