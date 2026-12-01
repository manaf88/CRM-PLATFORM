import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import aiConfig from './config/ai.config';
import appConfig from './config/app.config';
import authConfig from './config/auth.config';
import databaseConfig from './config/database.config';
import mailConfig from './config/mail.config';
import { envValidationSchema } from './config/validation';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { CompaniesModule } from './modules/companies/companies.module';
import { MembershipsModule } from './modules/memberships/memberships.module';
import { UsersModule } from './modules/users/users.module';
import { ContentModule } from './modules/content/content.module';
import { BrandProfilesModule } from './modules/brand-profiles/brand-profiles.module';
import { AiModule } from './modules/ai/ai.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { LeadsModule } from './modules/leads/leads.module';
import { FilesModule } from './modules/files/files.module';
import { ReportsModule } from './modules/reports/reports.module';
import storageConfig from './config/storage.config';
import dashboardConfig from './config/dashboard.config';
import { InvitationsModule } from './modules/invitations/invitations.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AutomationsModule } from './modules/automations/automations.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { ResponsibilitiesModule } from './modules/responsibilities/responsibilities.module';
import { AdminModule } from './modules/admin/admin.module';
import { AttachmentsModule } from './modules/attachments/attachments.module';
import { MailModule } from './modules/mail/mail.module';
import { RemindersModule } from './modules/reminders/reminders.module';
import { FinanceModule } from './modules/finance/finance.module';
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [
        appConfig,
        databaseConfig,
        authConfig,
        aiConfig,
        storageConfig,
        dashboardConfig,
        mailConfig,
      ],
      validationSchema: envValidationSchema,
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 100,
      },
    ]),
    // Ageing reminders and the daily digest run on a timer inside the API;
    // there is no separate worker process to put them in.
    ScheduleModule.forRoot(),
    MailModule,
    DatabaseModule,
    UsersModule,
    AuthModule,
    MembershipsModule,
    CompaniesModule,
    BrandProfilesModule,
    ContentModule,
    AiModule,
    ApprovalsModule,
    FilesModule,
    LeadsModule,
    ReportsModule,
    InvitationsModule,
    TasksModule,
    NotificationsModule,
    AutomationsModule,
    CampaignsModule,
    ResponsibilitiesModule,
    AdminModule,
    RemindersModule,
    AttachmentsModule,
    FinanceModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
