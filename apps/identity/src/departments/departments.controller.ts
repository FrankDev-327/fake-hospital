import {
  Body,
  ConflictException,
  Controller,
  Get,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { uniqueViolation } from '@hospital/db';
import { ZodPipe } from '@hospital/http';
import { Department } from '../database/entities/department.entity.js';
import { AuditPublisher } from '@hospital/audit-client';
import { requestMeta } from '@hospital/audit-client';

const CreateDepartmentBody = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_]{2,20}$/),
  name: z.string().trim().min(2).max(100),
});

@Controller('departments')
export class DepartmentsController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditPublisher,
  ) {}

  /** Small, fixed list (a hospital has tens of departments): no pagination needed. */
  @Get()
  list() {
    return this.dataSource
      .getRepository(Department)
      .find({ order: { name: 'ASC' } });
  }

  @Roles('admin')
  @Post()
  async create(
    @Body(new ZodPipe(CreateDepartmentBody))
    body: z.infer<typeof CreateDepartmentBody>,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    try {
      return await this.dataSource.transaction(async (m) => {
        const department = await m.save(m.create(Department, body));
        await this.audit.record(m, requestMeta(req), {
          action: 'create',
          actorId: user.id,
          actorRole: user.role,
          entityType: 'department',
          entityId: department.id,
        });
        return department;
      });
    } catch (error) {
      if (uniqueViolation(error))
        throw new ConflictException({ error: 'department_exists' });
      throw error;
    }
  }
}
