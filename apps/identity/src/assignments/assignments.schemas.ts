import { z } from 'zod';

const MAX_SHARED_DAYS = 30;
// Free text that travels in events and audit: keep it short, no names or diagnoses.
const reason = z.string().trim().min(3).max(200);

export const AssignDoctorBody = z
  .object({
    patientId: z.uuid(),
    doctorId: z.uuid(),
    kind: z.enum(['primary', 'shared']),
    reason: reason.nullable().default(null),
    /** Required for shared, not allowed for primary (a primary ends with a handover or end). */
    endsAt: z.coerce.date().nullable().default(null),
  })
  .superRefine((b, ctx) => {
    if (b.kind === 'shared') {
      if (!b.endsAt) {
        ctx.addIssue({
          code: 'custom',
          path: ['endsAt'],
          message: 'required for shared access',
        });
      } else if (b.endsAt.getTime() <= Date.now()) {
        ctx.addIssue({
          code: 'custom',
          path: ['endsAt'],
          message: 'must be in the future',
        });
      } else if (
        b.endsAt.getTime() >
        Date.now() + MAX_SHARED_DAYS * 86_400_000
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['endsAt'],
          message: `at most ${MAX_SHARED_DAYS} days`,
        });
      }
    }
    if (b.kind === 'primary' && b.endsAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsAt'],
        message: 'not allowed for primary',
      });
    }
  });
export type AssignDoctorBody = z.infer<typeof AssignDoctorBody>;

export const HandoverBody = z.object({
  patientId: z.uuid(),
  toDoctorId: z.uuid(),
  reason: reason.nullable().default(null),
});
export type HandoverBody = z.infer<typeof HandoverBody>;

export const AssignNurseBody = z.object({
  doctorId: z.uuid(),
  nurseId: z.uuid(),
});
export type AssignNurseBody = z.infer<typeof AssignNurseBody>;

const includeEnded = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/** At least one filter: an unfiltered list of every assignment in the hospital isn't useful. */
export const ListDoctorPatientQuery = z
  .object({
    patientId: z.uuid().optional(),
    doctorId: z.uuid().optional(),
    includeEnded,
  })
  .refine((q) => q.patientId || q.doctorId, {
    message: 'patientId or doctorId is required',
  });
export type ListDoctorPatientQuery = z.infer<typeof ListDoctorPatientQuery>;

export const ListDoctorNurseQuery = z
  .object({
    doctorId: z.uuid().optional(),
    nurseId: z.uuid().optional(),
    includeEnded,
  })
  .refine((q) => q.doctorId || q.nurseId, {
    message: 'doctorId or nurseId is required',
  });
export type ListDoctorNurseQuery = z.infer<typeof ListDoctorNurseQuery>;
