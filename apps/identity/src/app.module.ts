import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditClientModule } from '@hospital/audit-client';
import { AuthModule } from '@hospital/auth';
import { ACCESS_TOPIC, STAFF_TOPIC } from '@hospital/contracts';
import { databaseHealthCheck } from '@hospital/db';
import { EventsModule } from '@hospital/events';
import { HealthModule } from '@hospital/health';
import { MetricsModule } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { AssignmentsController } from './assignments/assignments.controller.js';
import { AssignmentsService } from './assignments/assignments.service.js';
import { BirthAccessHandler } from './assignments/birth-access.handler.js';
import { BreakGlassController } from './assignments/break-glass.controller.js';
import { KnownPatientsProjection } from './assignments/known-patients.projection.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { localJwks } from './auth/signing-key.js';
import { TokenService } from './auth/token.service.js';
import { DepartmentsController } from './departments/departments.controller.js';
import { StaffController } from './staff/staff.controller.js';
import { StaffService } from './staff/staff.service.js';

@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    HealthModule.forRoot({ checks: [databaseHealthCheck] }),
    MetricsModule.forRoot('identity'),
    EventsModule.forRoot({
      serviceName: 'identity',
      publish: true,
      consume: true, // patient.registered -> known_patients; birth saga commands
      // compacted: a new service can rebuild who-sees-whom from the start of the topic
      topics: [
        { name: ACCESS_TOPIC, compacted: true },
        { name: STAFF_TOPIC, compacted: true },
      ],
    }),
    AuditClientModule,
    // identity checks its own tokens with the key in memory
    AuthModule.forRoot({
      jwks: { inject: [], useFactory: () => localJwks() as never },
    }),
  ],
  controllers: [
    AuthController,
    AssignmentsController,
    BreakGlassController,
    DepartmentsController,
    StaffController,
  ],
  providers: [
    AuthService,
    AssignmentsService,
    BirthAccessHandler,
    KnownPatientsProjection,
    TokenService,
    StaffService,
  ],
})
export class AppModule {}
