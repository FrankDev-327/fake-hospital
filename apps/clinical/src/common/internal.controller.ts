import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { z } from 'zod';
import { Internal } from '@hospital/auth';
import { ChartKeys } from '@hospital/crypto';
import { ZodPipe } from '@hospital/http';
import { Allergy } from '../database/entities/allergy.entity.js';
import { FIELDS } from './chart-keys.js';

const PatientIds = z.object({ patientIds: z.array(z.uuid()).max(3000) });
type PatientIds = z.infer<typeof PatientIds>;

/** Service-to-service routes (service token, never through the gateway). */
@Controller('internal/clinical')
export class ClinicalInternalController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly keys: ChartKeys,
  ) {}

  /**
   * Downtime snapshot, per admitted patient: ACTIVE allergies (substance + severity: the most
   * important line on the sheet), current diagnoses (code + title), and the latest value of
   * each vital sign. Decrypted here, sent over the internal network to documents, which puts
   * them only into password-protected PDFs.
   */
  @Internal('documents')
  @Post('summary')
  @HttpCode(200)
  async summary(@Body(new ZodPipe(PatientIds)) body: PatientIds) {
    const ids = body.patientIds;
    if (!ids.length) return [];
    const allergies = await this.dataSource
      .getRepository(Allergy)
      .findBy({ patientId: In(ids), status: 'active' });
    const diagnoses = (await this.dataSource.query(
      `SELECT d.patient_id, d.icd10_code, c.title
         FROM diagnoses d JOIN icd10_codes c ON c.code = d.icd10_code
        WHERE d.patient_id = ANY($1::uuid[]) AND d.status IN ('provisional', 'confirmed')
          AND NOT EXISTS (SELECT 1 FROM diagnoses r WHERE r.replaces_id = d.id)`,
      [ids],
    )) as { patient_id: string; icd10_code: string; title: string }[];
    // latest reading per patient and type, last 3 days only (partition pruning keeps it cheap)
    const vitals = (await this.dataSource.query(
      `SELECT DISTINCT ON (patient_id, type) id, patient_id, type, value_enc, value2_enc, unit, recorded_at
         FROM observations
        WHERE patient_id = ANY($1::uuid[]) AND status = 'active' AND recorded_at > now() - interval '3 days'
        ORDER BY patient_id, type, recorded_at DESC`,
      [ids],
    )) as {
      id: string;
      patient_id: string;
      type: string;
      value_enc: Buffer;
      value2_enc: Buffer | null;
      unit: string;
      recorded_at: Date;
    }[];

    return Promise.all(
      ids.map(async (patientId) => {
        const key = await this.keys.forRead(patientId);
        return {
          patientId,
          allergies: allergies
            .filter((a) => a.patientId === patientId)
            .map((a) => ({
              substance: this.keys.openOptional(
                key,
                FIELDS.allergySubstance,
                a.id,
                a.substanceEnc,
              ),
              severity: a.severity,
            })),
          diagnoses: diagnoses
            .filter((d) => d.patient_id === patientId)
            .map((d) => ({ code: d.icd10_code, title: d.title })),
          vitals: vitals
            .filter((v) => v.patient_id === patientId)
            .map((v) => ({
              type: v.type,
              value: this.keys.openOptional(
                key,
                'observations.value',
                v.id,
                v.value_enc,
              ),
              value2: this.keys.openOptional(
                key,
                'observations.value2',
                v.id,
                v.value2_enc,
              ),
              unit: v.unit,
              recordedAt: v.recorded_at,
            })),
        };
      }),
    );
  }
}
