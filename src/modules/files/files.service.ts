import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { MembershipsService } from '../memberships/memberships.service';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { FileEntity } from './entities/file.entity';
import { StorageService } from './storage.service';

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;

/**
 * What work actually arrives as: pictures, documents, the odd video, and a
 * zip of a logo pack. Anything executable is refused — this list is an
 * allowlist for that reason, not a formality.
 */
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'application/pdf',
  'video/mp4',
  'video/quicktime',
  // Office documents, old and new.
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/csv',
  'text/plain',
  // Logo packs and the like.
  'application/zip',
  'application/x-zip-compressed',
]);

/** Roles held by the client's own people, not the agency's. */
const CLIENT_ROLES: CompanyMembershipRole[] = [
  CompanyMembershipRole.CLIENT_OWNER,
  CompanyMembershipRole.CLIENT_REVIEWER,
];

@Injectable()
export class FilesService {
  constructor(
    @InjectRepository(FileEntity)
    private readonly filesRepository: Repository<FileEntity>,
    private readonly storageService: StorageService,
    private readonly membershipsService: MembershipsService,
  ) {}

  async uploadCompanyFile(
    companyId: string,
    file: Express.Multer.File,
    currentUser: RequestUser,
  ): Promise<FileEntity> {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    this.validateFile(file);

    const storageKey = this.buildStorageKey(companyId, file.originalname);

    await this.storageService.uploadFile({
      key: storageKey,
      buffer: file.buffer,
      mimeType: file.mimetype,
    });

    const fileEntity = this.filesRepository.create({
      companyId,
      uploadedById: currentUser.id,
      storageKey,
      bucket: this.storageService.getBucket(),
      originalName: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
    });

    return this.filesRepository.save(fileEntity);
  }

  /**
   * One file of this client. With `currentUser`, a person who works for the
   * client rather than the agency only gets files they can already see: the
   * ones on a post that has been shown to them. Anything else answers 404, the
   * same as a file that does not exist — so a file id cannot be probed.
   */
  async findOne(
    companyId: string,
    fileId: string,
    currentUser?: RequestUser,
  ): Promise<FileEntity> {
    const file = await this.filesRepository.findOne({
      where: {
        id: fileId,
        companyId,
      },
    });

    if (
      !file ||
      (currentUser &&
        (await this.isClientOnlyMember(companyId, currentUser)) &&
        !(await this.isOnVisiblePost(companyId, fileId)))
    ) {
      throw new NotFoundException('File not found');
    }

    return file;
  }

  /**
   * A link to the file. `inline` asks the browser to render it — images and
   * PDFs open in a tab instead of landing in the downloads folder — which is
   * what a preview pane needs.
   */
  async getDownloadUrl(
    companyId: string,
    fileId: string,
    disposition: 'attachment' | 'inline' = 'attachment',
    currentUser?: RequestUser,
  ) {
    const file = await this.findOne(companyId, fileId, currentUser);

    const expiresInSeconds = 15 * 60;

    const url = await this.storageService.getSignedDownloadUrl(
      file.storageKey,
      expiresInSeconds,
      {
        disposition,
        fileName: file.originalName,
        mimeType: file.mimeType,
      },
    );

    return {
      url,
      expiresInSeconds,
      disposition,
    };
  }

  /**
   * True when the caller works for the client rather than the agency —
   * the same test the post list uses. Platform admins and anybody holding a
   * single agency role on this client are not.
   */
  private async isClientOnlyMember(
    companyId: string,
    currentUser: RequestUser,
  ): Promise<boolean> {
    if (currentUser.platformRole !== PlatformRole.USER) {
      return false;
    }

    const roles = await this.membershipsService.findActiveMembershipRoles(
      currentUser.id,
      companyId,
    );

    return roles.every((role) => CLIENT_ROLES.includes(role));
  }

  /**
   * Whether the file is on a post the client may see — as a post attachment
   * or a post asset — and the post is past the agency's own drafting and
   * internal review.
   */
  private async isOnVisiblePost(
    companyId: string,
    fileId: string,
  ): Promise<boolean> {
    const rows: unknown[] = await this.filesRepository.query(
      `
      SELECT 1
      FROM posts p
      WHERE p.company_id = $1
        AND p.status NOT IN ('DRAFT', 'IN_INTERNAL_REVIEW')
        AND (
          EXISTS (
            SELECT 1 FROM entity_attachments ea
            WHERE ea.company_id = $1
              AND ea.entity_type = 'POST'
              AND ea.entity_id = p.id
              AND ea.file_id = $2
          )
          OR EXISTS (
            SELECT 1 FROM post_assets pa
            WHERE pa.company_id = $1
              AND pa.post_id = p.id
              AND pa.file_id = $2
          )
        )
      LIMIT 1
      `,
      [companyId, fileId],
    );

    return rows.length > 0;
  }

  private validateFile(file: Express.Multer.File): void {
    if (file.size > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException('File size exceeds 25MB limit');
    }

    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(`Unsupported file type: ${file.mimetype}`);
    }

    if (!file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Uploaded file is empty');
    }
  }

  private buildStorageKey(companyId: string, originalName: string): string {
    const extension = this.extractExtension(originalName);

    return `companies/${companyId}/${randomUUID()}${extension}`;
  }

  private extractExtension(originalName: string): string {
    const lastDotIndex = originalName.lastIndexOf('.');

    if (lastDotIndex === -1) {
      return '';
    }

    return originalName.slice(lastDotIndex).toLowerCase();
  }
}
