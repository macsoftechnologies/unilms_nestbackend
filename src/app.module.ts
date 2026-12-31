import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TenantMiddleware } from './common/middleware/tenant.middleware';
import { AuditContextMiddleware } from './common/audit/audit-context.middleware';
import { AuditContextInterceptor } from './common/audit/audit-context.interceptor';
import { AuditModule } from './common/audit/audit.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './common/redis/redis.module';
import { SubscriptionModule } from './common/subscription/subscription.module';
import { AccessModule } from './common/access/access.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { TenantBindingGuard } from './common/guards/tenant-binding.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { ModuleAccessGuard } from './common/guards/module-access.guard';
import { LmsFeatureGuard } from './common/guards/lms-feature.guard';
import { AuthModule } from './modules/auth/auth.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { SuperAdminModule } from './modules/superadmin/superadmin.module';
import { AcademicsModule } from './modules/academics/academics.module';
import { AdmissionsModule } from './modules/admissions/admissions.module';
import { StudentsModule } from './modules/students/students.module';
import { StaffModule } from './modules/staff/staff.module';
import { LeavesModule } from './modules/leaves/leaves.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { ExaminationsModule } from './modules/examinations/examinations.module';
import { ObeModule } from './modules/obe/obe.module';
import { FinanceModule } from './modules/finance/finance.module';
import { HostelModule } from './modules/hostel/hostel.module';
import { TransportModule } from './modules/transport/transport.module';
import { LibraryModule } from './modules/library/library.module';
import { FrontOfficeModule } from './modules/front-office/front-office.module';
import { FacultyModule } from './modules/faculty/faculty.module';
import { TeachingMethodsModule } from './modules/teaching-methods/teaching-methods.module';
import { LearningActivitiesModule } from './modules/learning-activities/learning-activities.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { OnlinePaymentsModule } from './modules/online-payments/online-payments.module';
import { SmsModule } from './modules/sms/sms.module';
import { LmsModule } from './modules/lms/lms.module';
import { CbtModule } from './modules/cbt/cbt.module';
import { ParentModule } from './modules/parent/parent.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PlacementsModule } from './modules/placements/placements.module';
import { FilesModule } from './modules/files/files.module';
import { CareerModule } from './modules/career/career.module';
import { InterviewModule } from './modules/interview/interview.module';
import { DataImportModule } from './modules/data-import/data-import.module';
import { MentoringModule } from './modules/mentoring/mentoring.module';
import { SurveysModule } from './modules/surveys/surveys.module';
import { EventsModule } from './modules/events/events.module';
import { ResearchModule } from './modules/research/research.module';
import { AlumniModule } from './modules/alumni/alumni.module';
import { DpdpModule } from './modules/dpdp/dpdp.module';
import { AccreditationModule } from './modules/accreditation/accreditation.module';
import { StaffAttendanceModule } from './modules/staff-attendance/staff-attendance.module';
import { StoresModule } from './modules/stores/stores.module';
import { OpsS5Module } from './modules/ops-s5/ops-s5.module';
import { PlatformS5Module } from './modules/platform-s5/platform-s5.module';
import { HealthController } from './modules/health/health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    ScheduleModule.forRoot(),
    RedisModule,
    PrismaModule,
    AuditModule,
    SubscriptionModule,
    AccessModule,
    AuthModule,
    TenantsModule,
    SuperAdminModule,
    AcademicsModule,
    AdmissionsModule,
    StudentsModule,
    StaffModule,
    LeavesModule,
    PayrollModule,
    AttendanceModule,
    ExaminationsModule,
    ObeModule,
    FinanceModule,
    HostelModule,
    TransportModule,
    LibraryModule,
    FrontOfficeModule,
    FacultyModule,
    TeachingMethodsModule,
    LearningActivitiesModule,
    ProjectsModule,
    OnlinePaymentsModule,
    SmsModule,
    LmsModule,
    CbtModule,
    ParentModule,
    NotificationsModule,
    PlacementsModule,
    FilesModule,
    CareerModule,
    InterviewModule,
    DataImportModule,
    MentoringModule,
    OpsS5Module,
    PlatformS5Module,
    SurveysModule,
    EventsModule,
    ResearchModule,
    AlumniModule,
    DpdpModule,
    AccreditationModule,
    StaffAttendanceModule,
    StoresModule,
  ],
  controllers: [HealthController],
  providers: [
    // 1. First: JWT Authentication Guard (Default-Deny)
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    // 2. Second: Multi-Tenant Token Context Binding & Isolation Guard
    {
      provide: APP_GUARD,
      useClass: TenantBindingGuard,
    },
    // 3. Third: Role-Based Access Control (RBAC) Guard
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    // 3b. Subscription module enforcement (LMS / OBE switched off for the institution)
    {
      provide: APP_GUARD,
      useClass: ModuleAccessGuard,
    },
    // 3c. Per-feature LMS switch enforcement
    {
      provide: APP_GUARD,
      useClass: LmsFeatureGuard,
    },
    // 4. Fourth: Populate Audit Request Context after Auth/Tenant Guards
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditContextInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(AuditContextMiddleware, TenantMiddleware).forRoutes('*');
  }
}
