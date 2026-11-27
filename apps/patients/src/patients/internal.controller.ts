import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { Internal } from '@hospital/auth';
import { ZodPipe } from '@hospital/http';
import { PatientsService } from './patients.service.js';

const MatchSenderBody = z.object({ email: z.email().max(254) });
const ContactBody = z.object({ patientId: z.uuid() });
const SummaryBody = z.object({ patientIds: z.array(z.uuid()).max(3000) });
type SummaryBody = z.infer<typeof SummaryBody>;
const CardsBody = z.object({ patientIds: z.array(z.uuid()).max(1000) });
type CardsBody = z.infer<typeof CardsBody>;
type ContactBody = z.infer<typeof ContactBody>;
type MatchSenderBody = z.infer<typeof MatchSenderBody>;

/**
 * Service-to-service routes (never through the gateway, service token required). Like every
 * controller: validates and calls the service, no queries here.
 */
@Controller('internal/patients')
export class PatientsInternalController {
  constructor(private readonly patients: PatientsService) {}

  /**
   * Doctor's schedule (admissions): who the booked patients are, so the front desk and the
   * doctor can read the day list. MRN and names only (names are plain text here, nothing to
   * decrypt), no date of birth, no OIB. Patients not found are left out. On a replica: a name
   * a few ms old is fine for a list. firstName is null for a newborn without a name yet.
   * The user's read of the schedule is audited by admissions, which asks on their behalf.
   */
  @Internal('admissions')
  @Post('cards')
  @HttpCode(200)
  cards(@Body(new ZodPipe(CardsBody)) body: CardsBody) {
    return this.patients.cards(body.patientIds);
  }

  /**
   * Appointment reminders: the patient's email address, and nothing else (no name, no OIB).
   * null when the patient has none. Field name must match PatientsService ('patients.email').
   */
  @Internal('documents')
  @Post('contact')
  @HttpCode(200)
  contact(@Body(new ZodPipe(ContactBody)) body: ContactBody) {
    return this.patients.contactEmail(body.patientId);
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
  matchSender(@Body(new ZodPipe(MatchSenderBody)) body: MatchSenderBody) {
    return this.patients.matchSender(body.email);
  }


  /**
   * Downtime snapshot: who the admitted patients are (name, date of birth, MRN): what a nurse
   * needs to identify the right patient at the bedside on paper. Nothing else.
   * firstName is null for a newborn without a name yet.
   */
  @Internal('documents')
  @Post('summary')
  @HttpCode(200)
  summary(@Body(new ZodPipe(SummaryBody)) body: SummaryBody) {
    return this.patients.downtimeSummary(body.patientIds);
  }

}
