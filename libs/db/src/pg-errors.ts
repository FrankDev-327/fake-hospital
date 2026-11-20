import { QueryFailedError } from 'typeorm';

interface PgDriverError {
  code?: string;
  constraint?: string;
}

/** The name of the unique constraint/index that was violated (Postgres 23505), or undefined. */
export const uniqueViolation = (error: unknown): string | undefined => {
  if (!(error instanceof QueryFailedError)) return undefined;
  const driverError = error.driverError as PgDriverError;
  return driverError.code === '23505' ? driverError.constraint : undefined;
};

/** True for a foreign key violation (Postgres 23503). */
export const foreignKeyViolation = (error: unknown): boolean =>
  error instanceof QueryFailedError &&
  (error.driverError as PgDriverError).code === '23503';

/** The name of the EXCLUDE constraint that was violated (Postgres 23P01), or undefined. */
export const exclusionViolation = (error: unknown): string | undefined => {
  if (!(error instanceof QueryFailedError)) return undefined;
  const driverError = error.driverError as PgDriverError;
  return driverError.code === '23P01' ? driverError.constraint : undefined;
};
