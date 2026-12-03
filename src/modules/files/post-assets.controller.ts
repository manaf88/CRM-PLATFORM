import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CompanyAccessGuard } from '../../common/guards/company-access.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AttachPostAssetDto } from './dto/attach-post-asset.dto';
import { PostAssetsService } from './post-assets.service';
import { CompanyRoles } from 'src/common/decorators/company-roles.decorator';
import { CompanyRolesGuard } from 'src/common/guards/company-roles.guard';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';

/** Who adds design files to a post — and the only people who may remove them. */
const POST_ASSET_ROLES = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
  CompanyMembershipRole.DESIGNER,
  CompanyMembershipRole.ART_DIRECTOR,
  CompanyMembershipRole.MARKETING_MANAGER,
  CompanyMembershipRole.VIDEO_EDITOR,
  CompanyMembershipRole.VIDEOGRAPHER,
  CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
];

@UseGuards(JwtAuthGuard, CompanyAccessGuard)
@Controller('companies/:companyId/posts/:postId/assets')
export class PostAssetsController {
  constructor(private readonly postAssetsService: PostAssetsService) {}
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(...POST_ASSET_ROLES)
  @Post()
  attachFileToPost(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @Body() dto: AttachPostAssetDto,
  ) {
    return this.postAssetsService.attachFileToPost(companyId, postId, dto);
  }

  @Get()
  findPostAssets(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.postAssetsService.findPostAssets(
      companyId,
      postId,
      currentUser,
    );
  }

  // It was open to every member, client accounts included.
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(...POST_ASSET_ROLES)
  @Delete(':assetId')
  removePostAsset(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string,
  ) {
    return this.postAssetsService.removePostAsset(companyId, postId, assetId);
  }
}
