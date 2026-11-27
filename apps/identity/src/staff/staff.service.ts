import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, MoreThan } from 'typeorm';
import type { EntityManager, FindOptionsWhere } from 'typeorm';
import { STAFF_CHANGED, STAFF_TOPIC } from '@hospital/contracts';
import type { AuthUser, StaffChanged } from '@hospital/contracts';
import { OutboxService } from '@hospital/events';
import { foreignKeyViolation, uniqueViolation } from '@hospital/db';
import { Staff } from '../database/entities/staff.entity.js';
import { AuditPublisher } from '@hospital/audit-client';
import { hashPassword } from '../auth/password.js';
import type { RequestMeta } from '@hospital/audit-client';
import type { CreateStaffBody, ListStaffQuery } from './staff.schemas.js';

/** What the API returns for a staff member: never the password hash. */
export const toStaffView = (s: Staff) => ({
  id: s.id,
  role: s.role,
  firstName: s.firstName,
  lastName: s.lastName,
  email: s.email,
  departmentId: s.departmentId,
  licenseNumber: s.licenseNumber,
  inboxCode: s.inboxCode,
  isActive: s.isActive,
  lastLoginAt: s.lastLoginAt,
  createdAt: s.createdAt,
});

/** Name card of a colleague: no email, no login data. */
export const toStaffCard = (s: Staff) => ({
  id: s.id,
  role: s.role,
  firstName: s.firstName,
  lastName: s.lastName,
  departmentId: s.departmentId,
  licenseNumber: s.licenseNumber,
});

const CONFLICTS: Record<string, string> = {
  UQ_staff_email: 'email_taken',
  UQ_staff_license_number: 'license_number_taken',
  UQ_staff_inbox_code: 'inbox_code_taken',
};

@Injectable()
export class StaffService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditPublisher,
    private readonly outbox: OutboxService,
  ) {}

  /** staff.changed for other services (documents emails doctors). Call in every staff change. */
  private publish(m: EntityManager, s: Staff) {
    const payload: StaffChanged = {
      staffId: s.id,
      role: s.role,
      email: s.email,
      inboxCode: s.inboxCode,
      isActive: s.isActive,
      version: s.version,
    };
    return this.outbox.add(m, {
      topic: STAFF_TOPIC,
      key: s.id,
      type: STAFF_CHANGED,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  async create(body: CreateStaffBody, actor: AuthUser, meta: RequestMeta) {
    const { password, ...fields } = body;
    const passwordHash = await hashPassword(password);
    try {
      return await this.dataSource.transaction(async (m) => {
        const staff = await m.save(
          m.create(Staff, { ...fields, passwordHash }),
        );
        await this.audit.record(m, meta, {
          action: 'create',
          actorId: actor.id,
          actorRole: actor.role,
          entityType: 'staff',
          entityId: staff.id,
          metadata: { role: staff.role },
        });
        await this.publish(m, staff);
        return toStaffView(staff);
      });
    } catch (error) {
      const constraint = uniqueViolation(error);
      if (constraint)
        throw new ConflictException({
          error: CONFLICTS[constraint] ?? 'conflict',
        });
      if (foreignKeyViolation(error))
        throw new BadRequestException({ error: 'unknown_department' });
      throw error;
    }
  }

  async list(query: ListStaffQuery) {
    const where: FindOptionsWhere<Staff> = {};
    if (query.role) where.role = query.role;
    if (query.after) where.id = MoreThan(query.after);
    // UUIDv7 ids are time ordered, so ORDER BY id = creation order and keyset paging is stable
    const rows = await this.dataSource
      .getRepository(Staff)
      .find({ where, order: { id: 'ASC' }, take: query.limit });
    return {
      items: rows.map(toStaffView),
      next: rows.length === query.limit ? rows.at(-1)!.id : null,
    };
  }

  async card(id: string) {
    const s = await this.dataSource.getRepository(Staff).findOneBy({ id });
    if (!s) throw new NotFoundException({ error: 'staff_not_found' });
    return toStaffCard(s);
  }

  /**
   * Directory of active doctors or nurses for pickers (front desk picks a doctor's schedule,
   * the birth form picks the nurses who helped). Cards only, sorted by name. A hospital has a
   * few hundred of each at most, so one list without paging.
   */
  async directory(role: 'doctor' | 'nurse') {
    const rows = await this.dataSource.getRepository(Staff).find({
      where: { role, isActive: true },
      order: { lastName: 'ASC', firstName: 'ASC', id: 'ASC' },
    });
    return { items: rows.map(toStaffCard) };
  }

  async get(id: string) {
    const staff = await this.dataSource.getRepository(Staff).findOneBy({ id });
    if (!staff) throw new NotFoundException({ error: 'staff_not_found' });
    return toStaffView(staff);
  }
}
