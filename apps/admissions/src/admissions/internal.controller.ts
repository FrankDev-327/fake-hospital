import { Controller, HttpCode, Post } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Internal } from '@hospital/auth';

/** Service-to-service routes (service token, never through the gateway). */
@Controller('internal/admissions')
export class AdmissionsInternalController {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Downtime snapshot: who lies where right now (every open admission with its bed).
   * Ids and places only; documents asks the other services for the rest.
   */
  @Internal('documents')
  @Post('active')
  @HttpCode(200)
  active() {
    return this.dataSource.query(
      `SELECT a.id AS "admissionId", a.patient_id AS "patientId", a.admitted_at AS "admittedAt",
              w.code AS "wardCode", w.name AS "wardName", r.code AS "room", b.code AS "bed"
         FROM admissions a
         JOIN bed_stays s ON s.admission_id = a.id AND s.ends_at IS NULL
         JOIN beds b ON b.id = s.bed_id
         JOIN rooms r ON r.id = b.room_id
         JOIN wards w ON w.id = r.ward_id
        WHERE a.status IN ('active', 'discharging')
        ORDER BY w.code, r.code, b.code`,
    ) as Promise<unknown[]>;
  }
}
