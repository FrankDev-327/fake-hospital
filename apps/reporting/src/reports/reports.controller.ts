import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, Roles } from '@hospital/auth';
import type { AuthUser } from '@hospital/contracts';
import { ZodPipe } from '@hospital/http';
import {
  PeriodQuery,
  ReportsService,
  TrendsQuery,
} from './reports.service.js';

const AppointmentsQuery = z.intersection(
  PeriodQuery,
  z.object({ doctorId: z.uuid().optional() }),
);
type AppointmentsQuery = z.infer<typeof AppointmentsQuery>;

/**
 * Hospital reports. No patient data in any of them (the read model has none).
 *   occupancy: the care teams and admin (bed planning)
 *   flow, diagnoses, critical results, trends, top medicines: doctors and admin
 *   appointments: admin for every doctor, a doctor only for themself
 */
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Roles('admin', 'doctor', 'nurse')
  @Get('occupancy')
  occupancy() {
    return this.reports.occupancy();
  }

  @Roles('admin', 'doctor')
  @Get('admissions')
  admissions(@Query(new ZodPipe(PeriodQuery)) q: PeriodQuery) {
    return this.reports.admissionFlow(q);
  }

  @Roles('admin', 'doctor')
  @Get('appointments')
  appointments(
    @Query(new ZodPipe(AppointmentsQuery)) q: AppointmentsQuery,
    @CurrentUser() user: AuthUser,
  ) {
    // a doctor sees only their own numbers, whatever doctorId they ask for
    const doctorId = user.role === 'doctor' ? user.id : (q.doctorId ?? null);
    return this.reports.appointments({ from: q.from, to: q.to }, doctorId);
  }

  @Roles('admin', 'doctor')
  @Get('diagnoses')
  diagnoses(@Query(new ZodPipe(PeriodQuery)) q: PeriodQuery) {
    return this.reports.diagnoses(q);
  }

  /** Per-day numbers for the dashboard charts, optional ?ward=<code>. */
  @Roles('admin', 'doctor')
  @Get('trends')
  trends(@Query(new ZodPipe(TrendsQuery)) q: TrendsQuery) {
    return this.reports.trends(q);
  }

  /** Top 10 drugs by doses given in the period. */
  @Roles('admin', 'doctor')
  @Get('medication')
  medication(@Query(new ZodPipe(PeriodQuery)) q: PeriodQuery) {
    return this.reports.topMedication(q);
  }

  @Roles('admin', 'doctor')
  @Get('critical-results')
  criticalResults(@Query(new ZodPipe(PeriodQuery)) q: PeriodQuery) {
    return this.reports.criticalResults(q);
  }
}
