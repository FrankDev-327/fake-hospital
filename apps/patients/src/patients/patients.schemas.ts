import { z } from 'zod';
import { BLOOD_TYPES, SEXES } from '../database/entities/patient.entity.js';
import { isValidMbo, isValidOib } from './normalize.js';

const name = z.string().trim().min(1).max(100);
const oib = z
  .string()
  .trim()
  .refine(isValidOib, 'not a valid OIB (11 digits, check digit)');
const mbo = z.string().trim().refine(isValidMbo, 'not a valid MBO (9 digits)');
const dateOfBirth = z.iso.date().refine((d) => {
  const t = Date.parse(d);
  return t <= Date.now() && t >= Date.parse('1900-01-01');
}, 'must be between 1900-01-01 and today');

export const RegisterPatientBody = z.object({
  firstName: name,
  lastName: name,
  dateOfBirth,
  sex: z.enum(SEXES),
  oib: oib.nullable().default(null),
  mbo: mbo.nullable().default(null),
  email: z.email().max(254).nullable().default(null),
  phone: z.string().trim().min(6).max(30).nullable().default(null),
  address: z.string().trim().min(3).max(300).nullable().default(null),
  bloodType: z.enum(BLOOD_TYPES).nullable().default(null),
});
export type RegisterPatientBody = z.infer<typeof RegisterPatientBody>;

/**
 * Partial update. version is required (optimistic locking): if someone else changed the
 * patient since you loaded it, you get 409 instead of silently overwriting their change.
 * null clears an optional field; a missing key leaves it as it is.
 */
export const UpdatePatientBody = z
  .object({
    version: z.number().int().min(1),
    firstName: name.optional(),
    lastName: name.optional(),
    dateOfBirth: dateOfBirth.optional(),
    sex: z.enum(SEXES).optional(),
    oib: oib.nullable().optional(),
    mbo: mbo.nullable().optional(),
    email: z.email().max(254).nullable().optional(),
    phone: z.string().trim().min(6).max(30).nullable().optional(),
    address: z.string().trim().min(3).max(300).nullable().optional(),
    bloodType: z.enum(BLOOD_TYPES).nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 1, 'nothing to update');
export type UpdatePatientBody = z.infer<typeof UpdatePatientBody>;

/** Exactly one of: name text (fuzzy), OIB (exact), MBO (exact). */
export const SearchPatientsQuery = z
  .object({
    q: z.string().trim().min(3).max(100).optional(),
    oib: oib.optional(),
    mbo: mbo.optional(),
  })
  .refine(
    (s) => [s.q, s.oib, s.mbo].filter(Boolean).length === 1,
    'give exactly one of q, oib, mbo',
  );
export type SearchPatientsQuery = z.infer<typeof SearchPatientsQuery>;

export const AddContactBody = z.object({
  relationship: z.string().trim().min(2).max(50),
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().min(6).max(30),
});
export type AddContactBody = z.infer<typeof AddContactBody>;
