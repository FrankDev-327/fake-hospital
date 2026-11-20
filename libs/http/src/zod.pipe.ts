import { BadRequestException } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';

/**
 * Validates and parses a body/query with a Zod schema: @Body(new ZodPipe(LoginBody)) body: LoginBody.
 * Unknown keys are stripped by the schema (z.object default), so extra fields like "role" in a
 * self-service request can't sneak in (mass assignment). The 400 lists field paths and
 * messages, never the submitted values (they can be passwords or personal data).
 */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<
  unknown,
  z.infer<S>
> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.infer<S> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        error: 'validation_failed',
        issues: result.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    return result.data;
  }
}
