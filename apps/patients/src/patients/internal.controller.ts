import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { Internal } from '@hospital/auth';
import { BlindIndex, FieldCrypto } from '@hospital/crypto';
import { Patient } from '../database/entities/patient.entity.js';
import { ZodPipe } from '@hospital/http';
import { normalizeEmail } from './normalize.js';

const MatchSenderBody = z.object({ email: z.email().max(254) });
const ContactBody = z.object({ patientId: z.uuid() });
const SummaryBody = z.object({ patientIds: z.array(z.uuid()).max(3000) });
type SummaryBody = z.infer<typeof SummaryBody>;
type ContactBody = z.infer<typeof ContactBody>;
type MatchSenderBody = z.infer<typeof MatchSenderBody>;

/**
 * Service-to-service routes (never through the gateway, service token required).
 */
@Controller('internal/patients')
export class PatientsInternalController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly blind: BlindIndex,
    private readonly crypto: FieldCrypto,
  ) {}

  /**
   * Appointment reminders: the patient's email address, and nothing else (no name, no OIB).
   * null when the patient has none. Field name must match PatientsService ('patients.email').
   */
  @Internal('documents')
  @Post('contact')
  @HttpCode(200)
  async contact(@Body(new ZodPipe(ContactBody)) body: ContactBody) {
    const p = await this.dataSource.getRepository(Patient).findOne({
      where: { id: body.patientId },
      select: { id: true, dekEnc: true, emailEnc: true },
    });
    if (!p) return { found: false, email: null };
    if (!p.emailEnc) return { found: true, email: null };
    const key = await this.crypto.recordKey(p.dekEnc);
    return {
      found: true,
      email: this.crypto.decrypt(key, 'patients.email', p.emailEnc),
    };
  }

  /**
   * Email intake: whose email is this? Looked up through the email blind index (only patients
   * can compute it). Answers as little as possible:
   *   - how many patients use that address (family members can share one)
   *   - if exactly one: the id and whether they consented to sending documents by email
   * No name or anything else. Several matches or none = documents sends it to human review.
   */
  @Internal('documents')
  @Post('match-sender')
  @HttpCode(200)
  async matchSender(@Body(new ZodPipe(MatchSenderBody)) body: MatchSenderBody) {
    const hash = this.blind.hash('patients.email', normalizeEmail(body.email));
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
  }

  /**
   * Downtime snapshot: who the admitted patients are (name, date of birth, MRN): what a nurse
   * needs to identify the right patient at the bedside on paper. Nothing else.
   * firstName is null for a newborn without a name yet.
   */
  @Internal('documents')
  @Post('summary')
  @HttpCode(200)
  async summary(@Body(new ZodPipe(SummaryBody)) body: SummaryBody) {
    if (!body.patientIds.length) return [];
    const rows = await this.dataSource.getRepository(Patient).find({
      where: body.patientIds.map((id) => ({ id })),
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
          'patients.date_of_birth',
          p.dateOfBirthEnc,
        ),
      })),
    );
  }
}
