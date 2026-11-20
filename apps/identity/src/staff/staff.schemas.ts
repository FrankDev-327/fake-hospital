import { z } from 'zod';
import { STAFF_ROLES } from '@hospital/contracts';

export const CreateStaffBody = z
  .object({
    role: z.enum(STAFF_ROLES),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    email: z
      .email()
      .max(254)
      .transform((e) => e.toLowerCase()),
    /** Initial password set by the admin; an invite/reset flow can replace this later. */
    password: z.string().min(12).max(200),
    departmentId: z.uuid().nullable().default(null),
    licenseNumber: z.string().trim().min(3).max(50).nullable().default(null),
    inboxCode: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9]{4,20}$/)
      .nullable()
      .default(null),
  })
  // Same rules as the DB CHECKs, checked first for a readable 400 instead of a 500.
  .superRefine((s, ctx) => {
    const clinical = s.role === 'doctor' || s.role === 'nurse';
    if (clinical && !s.licenseNumber)
      ctx.addIssue({
        code: 'custom',
        path: ['licenseNumber'],
        message: 'required for doctors and nurses',
      });
    if (clinical && !s.departmentId)
      ctx.addIssue({
        code: 'custom',
        path: ['departmentId'],
        message: 'required for doctors and nurses',
      });
    if (s.inboxCode && s.role !== 'doctor')
      ctx.addIssue({
        code: 'custom',
        path: ['inboxCode'],
        message: 'doctors only',
      });
  });
export type CreateStaffBody = z.infer<typeof CreateStaffBody>;

export const ListStaffQuery = z.object({
  role: z.enum(STAFF_ROLES).optional(),
  /** keyset pagination: the last id of the previous page */
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListStaffQuery = z.infer<typeof ListStaffQuery>;
