import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { Internal } from '@hospital/auth';
import { ZodPipe } from '@hospital/http';

const PatientIds = z.object({ patientIds: z.array(z.uuid()).max(3000) });
type PatientIds = z.infer<typeof PatientIds>;

/** Service-to-service routes (service token, never through the gateway). */
@Controller('internal/medication')
export class MedicationInternalController {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Downtime snapshot: current prescriptions of these patients, with the last given dose, so
   * a nurse working on paper knows what's due and when it was last given. No free text.
   */
  @Internal('documents')
  @Post('active')
  @HttpCode(200)
  async active(@Body(new ZodPipe(PatientIds)) body: PatientIds) {
    if (!body.patientIds.length) return [];
    return this.dataSource.query(
      `SELECT p.patient_id AS "patientId", d.name AS "drug", p.dose_amount AS "doseAmount",
              p.dose_unit AS "doseUnit", p.route, p.interval_hours AS "intervalHours",
              p.as_needed AS "asNeeded",
              (SELECT max(a.administered_at) FROM medication_administrations a
                WHERE a.prescription_id = p.id AND a.status = 'given') AS "lastGivenAt"
         FROM prescriptions p JOIN medications d ON d.id = p.medication_id
        WHERE p.patient_id = ANY($1::uuid[]) AND p.status = 'active'
          AND (p.ends_at IS NULL OR p.ends_at > now())
        ORDER BY p.patient_id, d.name`,
      [body.patientIds],
    ) as Promise<unknown[]>;
  }
}
