import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { RequestMeta } from '@hospital/audit-client';
import type { AuthUser } from '@hospital/contracts';
import { uuidv7 } from '@hospital/db';
import { DocumentsService } from '../documents/documents.service.js';
import { fmtDate, renderPdf } from './pdf.js';
import type { PatientHeader } from './pdf.js';
import { ServiceClient } from './service-client.js';

// The parts of other services' responses used here (their full shapes live in those services).
interface StaffCard {
  firstName: string;
  lastName: string;
  role: string;
  licenseNumber: string | null;
}
interface Prescription {
  id: string;
  medication: { name: string; strength: string; form: string; atcCode: string };
  prescribedBy: string;
  doseAmount: string;
  doseUnit: string;
  route: string;
  intervalHours: number | null;
  asNeeded: boolean;
  instructions: string | null;
  startsAt: string;
  endsAt: string | null;
  status: string;
}
interface LabTestInfo {
  code: string;
  name: string;
  unit: string;
  refLow: number | null;
  refHigh: number | null;
}
interface LabOrder {
  id: string;
  orderedBy: string;
  orderedAt: string;
  collectedAt: string | null;
  status: string;
  tests: LabTestInfo[];
  results: {
    testCode: string;
    value: number | null;
    valueText: string | null;
    unit: string;
    flag: string | null;
    resultedAt: string;
  }[];
}
interface Admission {
  id: string;
  encounterId: string;
  status: string;
  admittedAt: string;
  dischargedAt: string | null;
  bed: { ward: { name: string }; room: string } | null;
}
interface Diagnosis {
  encounterId: string;
  icd10Code: string;
  icd10Title: string | null;
  rank: string;
  status: string;
}
interface Note {
  type: string;
  status: string;
  body: string;
  authorId: string;
  signedAt: string | null;
}
interface Allergy {
  substance: string;
  severity: string;
  status: string;
}

const FLAG_MARK: Record<string, string> = {
  normal: '',
  low: 'L',
  high: 'H',
  critical_low: 'LL !',
  critical_high: 'HH !',
};

/**
 * Printable PDFs from real data. Every read goes to the owning service as the requesting user
 * (ServiceClient), so access rules and read audits apply exactly as on screen.
 */
@Injectable()
export class PrintingService {
  constructor(
    private readonly services: ServiceClient,
    private readonly documents: DocumentsService,
  ) {}

  async prescription(
    patientId: string,
    prescriptionId: string,
    req: Request,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const [patient, rx] = await Promise.all([
      this.patient(patientId, req),
      this.services.get<Prescription>(
        'medication',
        `/patients/${patientId}/prescriptions/${prescriptionId}`,
        req,
      ),
    ]);
    const prescriber = await this.staff(rx.prescribedBy, req);
    const documentId = uuidv7();
    const pdf = await renderPdf(
      { title: 'Prescription', documentId, patient },
      (w) => {
        w.heading('Medication').fields([
          ['Drug', `${rx.medication.name}`],
          ['ATC', rx.medication.atcCode],
          ['Dose', `${Number(rx.doseAmount)} ${rx.doseUnit}, ${rx.route}`],
          [
            'Schedule',
            rx.asNeeded
              ? `as needed${rx.intervalHours ? `, at most every ${rx.intervalHours} h` : ''}`
              : `every ${rx.intervalHours} h`,
          ],
          ['From', fmtDate(new Date(rx.startsAt))],
          ['Until', rx.endsAt ? fmtDate(new Date(rx.endsAt)) : 'until stopped'],
          ['Status', rx.status],
        ]);
        if (rx.instructions)
          w.heading('Instructions').paragraph(rx.instructions);
        w.heading('Prescribed by').fields([
          ['Doctor', `${prescriber.firstName} ${prescriber.lastName}`],
          ['License no.', prescriber.licenseNumber],
        ]);
      },
    );
    return this.documents.storeGenerated(
      patientId,
      'prescription',
      'Prescription',
      rx.id,
      pdf,
      actor,
      meta,
      documentId,
    );
  }

  async labReport(
    patientId: string,
    orderId: string,
    req: Request,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const [patient, orders] = await Promise.all([
      this.patient(patientId, req),
      this.services.get<{ items: LabOrder[] }>(
        'clinical',
        `/patients/${patientId}/lab-orders`,
        req,
      ),
    ]);
    const order = orders.items.find((o) => o.id === orderId);
    if (!order) throw new NotFoundException({ error: 'lab_order_not_found' });
    if (!order.results.length)
      throw new ConflictException({ error: 'no_results_yet' });
    const doctor = await this.staff(order.orderedBy, req);
    const documentId = uuidv7();
    const pdf = await renderPdf(
      { title: 'Laboratory report', documentId, patient },
      (w) => {
        w.fields([
          ['Ordered by', `${doctor.firstName} ${doctor.lastName}`],
          ['Ordered', fmtDate(new Date(order.orderedAt))],
          [
            'Sample collected',
            order.collectedAt ? fmtDate(new Date(order.collectedAt)) : null,
          ],
          [
            'Status',
            order.status === 'resulted'
              ? 'final'
              : 'PRELIMINARY: not all results yet',
          ],
        ]);
        w.heading('Results').table(
          [
            { title: 'Test', width: 0.34 },
            { title: 'Result', width: 0.18 },
            { title: 'Unit', width: 0.14 },
            { title: 'Reference', width: 0.2 },
            { title: 'Flag', width: 0.14 },
          ],
          order.tests.map((t) => {
            const r = order.results.find((x) => x.testCode === t.code);
            const ref =
              t.refLow !== null || t.refHigh !== null
                ? `${t.refLow ?? ''} - ${t.refHigh ?? ''}`
                : '';
            return [
              `${t.name} (${t.code})`,
              r
                ? r.value !== null
                  ? String(r.value)
                  : (r.valueText ?? '')
                : 'pending',
              t.unit,
              ref,
              r?.flag ? FLAG_MARK[r.flag] : '',
            ];
          }),
        );
        w.paragraph(
          'L/H = below/above reference range. LL/HH ! = critical value.',
        );
      },
    );
    return this.documents.storeGenerated(
      patientId,
      'lab_report',
      'Laboratory report',
      order.id,
      pdf,
      actor,
      meta,
      documentId,
    );
  }

  /**
   * Discharge letter for an admission: stay, diagnoses of that visit, allergies, and the signed
   * discharge note (required: the letter's text is the doctor's signed note, nothing invented).
   */
  async dischargeLetter(
    patientId: string,
    admissionId: string,
    req: Request,
    actor: AuthUser,
    meta: RequestMeta,
  ) {
    const [patient, admission, diagnoses, allergies] = await Promise.all([
      this.patient(patientId, req),
      this.services.get<Admission>(
        'admissions',
        `/patients/${patientId}/admissions/${admissionId}`,
        req,
      ),
      this.services.get<{ items: Diagnosis[] }>(
        'clinical',
        `/patients/${patientId}/diagnoses`,
        req,
      ),
      this.services.get<{ items: Allergy[] }>(
        'clinical',
        `/patients/${patientId}/allergies`,
        req,
      ),
    ]);
    const notes = await this.services.get<{ items: Note[] }>(
      'clinical',
      `/patients/${patientId}/notes?encounterId=${admission.encounterId}`,
      req,
    );
    const dischargeNote = notes.items.find(
      (n) => n.type === 'discharge' && n.status === 'signed',
    );
    if (!dischargeNote)
      throw new ConflictException({
        error: 'no_signed_discharge_note',
        hint: 'write and sign a discharge note first',
      });
    const author = await this.staff(dischargeNote.authorId, req);
    const visitDiagnoses = diagnoses.items.filter(
      (d) => d.encounterId === admission.encounterId,
    );
    const activeAllergies = allergies.items.filter(
      (a) => a.status === 'active',
    );

    const documentId = uuidv7();
    const pdf = await renderPdf(
      { title: 'Discharge letter', documentId, patient },
      (w) => {
        w.heading('Hospital stay').fields([
          ['Ward', admission.bed?.ward.name ?? null],
          ['Admitted', fmtDate(new Date(admission.admittedAt))],
          [
            'Discharged',
            admission.dischargedAt
              ? fmtDate(new Date(admission.dischargedAt))
              : 'not yet discharged (draft letter)',
          ],
        ]);
        w.heading('Diagnoses');
        if (visitDiagnoses.length) {
          w.table(
            [
              { title: 'ICD-10', width: 0.14 },
              { title: 'Diagnosis', width: 0.56 },
              { title: 'Rank', width: 0.15 },
              { title: 'Status', width: 0.15 },
            ],
            visitDiagnoses.map((d) => [
              d.icd10Code,
              d.icd10Title ?? '',
              d.rank,
              d.status,
            ]),
          );
        } else {
          w.paragraph('None recorded for this stay.');
        }
        w.heading('Allergies').paragraph(
          activeAllergies.length
            ? activeAllergies
                .map((a) => `${a.substance} (${a.severity})`)
                .join(', ')
            : 'No known allergies recorded.',
        );
        w.heading('Summary and recommendations').paragraph(dischargeNote.body);
        w.heading('Signed by').fields([
          ['Doctor', `${author.firstName} ${author.lastName}`],
          ['License no.', author.licenseNumber],
          [
            'Signed',
            dischargeNote.signedAt
              ? fmtDate(new Date(dischargeNote.signedAt))
              : null,
          ],
        ]);
      },
    );
    return this.documents.storeGenerated(
      patientId,
      'discharge_letter',
      'Discharge letter',
      admission.id,
      pdf,
      actor,
      meta,
      documentId,
    );
  }

  private async patient(
    patientId: string,
    req: Request,
  ): Promise<PatientHeader> {
    const p = await this.services.get<
      Omit<PatientHeader, 'firstName'> & { firstName: string | null }
    >('patients', `/patients/${patientId}`, req);
    return {
      // a newborn whose parents haven't chosen a name yet
      firstName: p.firstName ?? 'newborn',
      lastName: p.lastName,
      dateOfBirth: p.dateOfBirth,
      mrn: p.mrn,
      oib: p.oib,
    };
  }

  private staff(staffId: string, req: Request) {
    return this.services.get<StaffCard>(
      'identity',
      `/staff/${staffId}/card`,
      req,
    );
  }
}
