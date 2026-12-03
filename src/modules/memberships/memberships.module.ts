import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { CompanyMembership } from './entities/company-membership.entity';
import { MeMembershipsController } from './me-memberships.controller';
import { MemberRemovalService } from './member-removal.service';
import { MembershipsService } from './memberships.service';

@Module({
  imports: [TypeOrmModule.forFeature([CompanyMembership])],
  controllers: [MeMembershipsController],
  providers: [MembershipsService, MemberRemovalService],
  exports: [MembershipsService, MemberRemovalService],
})
export class MembershipsModule {}
