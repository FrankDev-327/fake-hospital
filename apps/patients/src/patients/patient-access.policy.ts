import { Injectable, NotFoundException } from '@nestjs/common';
import { AccessService } from '@hospital/access';
import type { AuthUser } from '@hospital/contracts';

/**
 * Who may open a patient's identity/contact details in THIS service:
 *   receptionist, admin: any patient (registration, check-in, assigning a doctor). This service
 *                        holds no clinical data, so that's demographics only.
 *   doctor, nurse:       only their own patients (shared access rule, @hospital/access)
 *   lab, pharmacy:       no (blocked by @Roles before this runs)
 * Every opening is audited by the AuditInterceptor (route has :patientId).
 * Not allowed = 404, same as "doesn't exist".
 */
@Injectable()
export class PatientAccessPolicy {
  constructor(private readonly access: AccessService) {}

  async require(user: AuthUser, patientId: string): Promise<void> {
    if (user.role === 'receptionist' || user.role === 'admin') return;
    if (user.role === 'doctor' || user.role === 'nurse')
      return this.access.require(user, patientId);
    throw new NotFoundException({ error: 'patient_not_found' });
  }
}
