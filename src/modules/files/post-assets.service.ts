import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { ContentPostStatus } from '../content/enums/content-post-status.enum';
import { MembershipsService } from '../memberships/memberships.service';

import { ContentPost } from '../content/entities/content-post.entity';
import { AttachPostAssetDto } from './dto/attach-post-asset.dto';
import { FileEntity } from './entities/file.entity';
import { PostAsset } from './entities/post-asset.entity';

@Injectable()
export class PostAssetsService {
  constructor(
    @InjectRepository(PostAsset)
    private readonly postAssetsRepository: Repository<PostAsset>,
    @InjectRepository(FileEntity)
    private readonly filesRepository: Repository<FileEntity>,
    @InjectRepository(ContentPost)
    private readonly postsRepository: Repository<ContentPost>,
    private readonly membershipsService: MembershipsService,
  ) {}

  async attachFileToPost(
    companyId: string,
    postId: string,
    dto: AttachPostAssetDto,
  ): Promise<PostAsset> {
    await this.ensurePostExists(companyId, postId);
    await this.ensureFileExists(companyId, dto.fileId);

    const postAsset = this.postAssetsRepository.create({
      companyId,
      postId,
      fileId: dto.fileId,
      assetType: dto.assetType,
    });

    return this.postAssetsRepository.save(postAsset);
  }

  /**
   * A client account gets the assets of posts shown to it only; for a post
   * still in drafting or internal review it is told the post does not exist.
   */
  async findPostAssets(
    companyId: string,
    postId: string,
    currentUser?: RequestUser,
  ): Promise<PostAsset[]> {
    await this.ensurePostExists(companyId, postId);

    if (
      currentUser &&
      (await this.membershipsService.isClientOnlyMember(
        currentUser,
        companyId,
      )) &&
      (await this.postsRepository.count({
        where: {
          id: postId,
          companyId,
          status: In([
            ContentPostStatus.DRAFT,
            ContentPostStatus.IN_INTERNAL_REVIEW,
          ]),
        },
      })) > 0
    ) {
      throw new NotFoundException('Post not found');
    }

    return this.postAssetsRepository.find({
      where: {
        companyId,
        postId,
      },
      relations: {
        file: true,
      },
      order: {
        createdAt: 'ASC',
      },
    });
  }

  async removePostAsset(
    companyId: string,
    postId: string,
    assetId: string,
  ): Promise<{ success: true }> {
    const asset = await this.postAssetsRepository.findOne({
      where: {
        id: assetId,
        companyId,
        postId,
      },
    });

    if (!asset) {
      throw new NotFoundException('Post asset not found');
    }

    await this.postAssetsRepository.remove(asset);

    return { success: true };
  }

  private async ensurePostExists(
    companyId: string,
    postId: string,
  ): Promise<void> {
    const post = await this.postsRepository.findOne({
      where: {
        id: postId,
        companyId,
      },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }
  }

  private async ensureFileExists(
    companyId: string,
    fileId: string,
  ): Promise<void> {
    const file = await this.filesRepository.findOne({
      where: {
        id: fileId,
        companyId,
      },
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }
  }
}
