import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AddMembershipRoles1756900000000 } from './migrations/1756900000000-AddMembershipRoles';
import { AddTaskApprovalFlow1789776000000 } from './migrations/1789776000000-AddTaskApprovalFlow';
import { AddFrontendSeams1790000000000 } from './migrations/1790000000000-AddFrontendSeams';
import { AddEntityAttachments1790100000000 } from './migrations/1790100000000-AddEntityAttachments';
import { TaskAdjustments1790200000000 } from './migrations/1790200000000-TaskAdjustments';
import { AddTaskAssignees1790300000000 } from './migrations/1790300000000-AddTaskAssignees';
import { TaskStepFlow1790400000000 } from './migrations/1790400000000-TaskStepFlow';
import { ParallelStepsAndNotificationActor1790500000000 } from './migrations/1790500000000-ParallelStepsAndNotificationActor';
import { AddVideoRoles1790600000000 } from './migrations/1790600000000-AddVideoRoles';
import { AddSupportMarketingDeveloperRoles1790700000000 } from './migrations/1790700000000-AddSupportMarketingDeveloperRoles';
import { FinanceFoundation1790800000000 } from './migrations/1790800000000-FinanceFoundation';
import { AuthSessions1790900000000 } from './migrations/1790900000000-AuthSessions';
import { ClientReportVisibility1791000000000 } from './migrations/1791000000000-ClientReportVisibility';
import { ReportVisibilityHistory1791100000000 } from './migrations/1791100000000-ReportVisibilityHistory';
import { WorkloadIndexes1791200000000 } from './migrations/1791200000000-WorkloadIndexes';
import { FinanceAccessPolicy1791300000000 } from './migrations/1791300000000-FinanceAccessPolicy';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.getOrThrow<string>('database.host'),
        port: configService.getOrThrow<number>('database.port'),
        username: configService.getOrThrow<string>('database.user'),
        password: configService.getOrThrow<string>('database.password'),
        database: configService.getOrThrow<string>('database.name'),

        autoLoadEntities: true,

        // Migrations are listed explicitly rather than by glob: the build
        // output layout differs from src, and a glob that silently matches
        // nothing in production is the worst possible failure here.
        migrations: [
          AddMembershipRoles1756900000000,
          AddTaskApprovalFlow1789776000000,
          AddFrontendSeams1790000000000,
          AddEntityAttachments1790100000000,
          TaskAdjustments1790200000000,
          AddTaskAssignees1790300000000,
          TaskStepFlow1790400000000,
          ParallelStepsAndNotificationActor1790500000000,
          AddVideoRoles1790600000000,
          AddSupportMarketingDeveloperRoles1790700000000,
          FinanceFoundation1790800000000,
          AuthSessions1790900000000,
          ClientReportVisibility1791000000000,
          ReportVisibilityHistory1791100000000,
          WorkloadIndexes1791200000000,
          FinanceAccessPolicy1791300000000,
        ],

        // Production has no other way to change the schema — there is no
        // deploy step that runs migrations — so the app applies pending ones
        // at boot. Every migration must therefore be safe to run twice.
        migrationsRun: true,

        // مهم جداً:
        // لا تستخدم synchronize في production.
        synchronize: configService.get<string>('app.nodeEnv') === 'development',

        logging: configService.get<string>('app.nodeEnv') === 'development',
      }),
    }),
  ],
})
export class DatabaseModule {}
