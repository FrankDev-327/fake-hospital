import { Injectable } from '@nestjs/common';
import { AccessService } from '@hospital/access';
import type { AuthUser } from '@hospital/contracts';

/**
 * Clinical data: ONLY the patient's treating doctors and their nurses (the shared access rule).
 * Reception, admin, lab and pharmacy have no route into this service's patient data
 * (@Roles stops them first; this is the per-patient check). Not allowed = 404.
 */
@Injectable()
export class ClinicalAccess {
  constructor(private readonly access: AccessService) {}

  require(user: AuthUser, patientId: string): Promise<void> {
    return this.access.require(user, patientId);
  }
}
