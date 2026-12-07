import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { BrandProfile } from '../brand-profiles/entities/brand-profile.entity';
import { ContentPostStatus } from '../content/enums/content-post-status.enum';
import { isNetworkPath } from './validators/is-attachment-link';
import { Campaign } from '../campaigns/entities/campaign.entity';
import { ContentPost } from '../content/entities/content-post.entity';
import { FileEntity } from '../files/entities/file.entity';
import { PostAsset } from '../files/entities/post-asset.entity';
import { Lead } from '../leads/entities/lead.entity';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { MembershipsService } from '../memberships/memberships.service';
import { StorageService } from '../files/storage.service';
import { TaskActivityLog } from '../tasks/entities/task-activity-log.entity';
import { TaskAttachment } from '../tasks/entities/task-attachment.entity';
import { Task } from '../tasks/entities/task.entity';
import { TaskActivityAction } from '../tasks/enums/task-activity-action.enum';
import { PlatformRole } from '../users/enums/platform-role.enum';
import {
  AttachmentLinkInputDto,
  AttachmentTextInputDto,
} from './dto/attachment-inputs.dto';
import { CreateAttachmentDto } from './dto/create-attachment.dto';
import { EntityAttachment } from './entities/entity-attachment.entity';
import { AttachmentEntityType } from './enums/attachment-entity-type.enum';
import { AttachmentErrorCode } from './enums/attachment-error-code.enum';
import { AttachmentKind } from './enums/attachment-kind.enum';

/** What attaching one item produced. */
type AttachOutcome = {
  attachment: EntityAttachment;
  /** False when the same file or link was already there — nothing new. */
  created: boolean;
  /** The file's name, for files; read once here so the log can keep it. */
  originalName: string | null;
};

/** What one attachment slot holds, before it is written. */
type AttachmentPayload =
  | { kind: AttachmentKind.FILE; fileId: string }
  | { kind: AttachmentKind.LINK; url: string }
  | { kind: AttachmentKind.TEXT; text: string };

export const MAX_ATTACHMENTS_PER_ENTITY = 20;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger(AttachmentsService.name);

  constructor(
    @InjectRepository(EntityAttachment)
    private readonly attachmentsRepository: Repository<EntityAttachment>,

    @InjectRepository(FileEntity)
    private readonly filesRepository: Repository<FileEntity>,

    @InjectRepository(Task)
    private readonly tasksRepository: Repository<Task>,

    @InjectRepository(ContentPost)
    private readonly postsRepository: Repository<ContentPost>,

    @InjectRepository(Campaign)
    private readonly campaignsRepository: Repository<Campaign>,

    @InjectRepository(Lead)
    private readonly leadsRepository: Repository<Lead>,

    @InjectRepository(BrandProfile)
    private readonly brandProfilesRepository: Repository<BrandProfile>,

    @InjectRepository(TaskAttachment)
    private readonly taskAttachmentsRepository: Repository<TaskAttachment>,

    @InjectRepository(PostAsset)
    private readonly postAssetsRepository: Repository<PostAsset>,

    @InjectRepository(TaskActivityLog)
    private readonly taskActivityLogsRepository: Repository<TaskActivityLog>,

    private readonly membershipsService: MembershipsService,
    private readonly storageService: StorageService,
  ) {}

  /**
   * With `currentUser`, a client account listing a post's attachments is told
   * a post still in drafting or internal review does not exist — the same
   * rule the post itself follows.
   */
  async list(
    companyId: string,
    entityType: AttachmentEntityType,
    entityId: string,
    currentUser?: RequestUser,
  ) {
    const resolvedId = await this.resolveEntityId(
      companyId,
      entityType,
      entityId,
    );

    if (
      entityType === AttachmentEntityType.POST &&
      currentUser &&
      (await this.membershipsService.isClientOnlyMember(
        currentUser,
        companyId,
      )) &&
      (await this.postsRepository.count({
        where: {
          id: resolvedId,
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

    const attachments = await this.attachmentsRepository.find({
      where: {
        companyId,
        entityType,
        entityId: resolvedId,
      },
      relations: {
        file: true,
        uploadedBy: true,
      },
      order: {
        createdAt: 'ASC',
      },
    });

    // Paths saved on posts before this rule existed never reach a client
    // account (BE-NP-1). Staff still see them, to clean them up.
    const visible =
      entityType === AttachmentEntityType.POST &&
      currentUser &&
      (await this.membershipsService.isClientOnlyMember(currentUser, companyId))
        ? attachments.filter(
            (attachment) =>
              !(
                attachment.kind === AttachmentKind.LINK &&
                isNetworkPath(attachment.url)
              ),
          )
        : attachments;

    return visible.map((attachment) => this.toView(attachment));
  }

  async add(
    companyId: string,
    entityType: AttachmentEntityType,
    entityId: string,
    dto: CreateAttachmentDto,
    currentUser: RequestUser,
  ) {
    const resolvedId = await this.resolveEntityId(
      companyId,
      entityType,
      entityId,
    );

    const outcome = await this.attach(this.attachmentsRepository.manager, {
      companyId,
      entityType,
      entityId: resolvedId,
      payload: this.payloadFrom(dto),
      label: dto.label ?? null,
      uploadedById: currentUser.id,
    });
    const { attachment } = outcome;

    // A double click returns the attachment that is already there; it is not
    // a second "added" in the history.
    if (outcome.created) {
      await this.logTaskActivity(
        this.taskActivityLogsRepository.manager,
        entityType,
        resolvedId,
        companyId,
        currentUser.id,
        TaskActivityAction.ATTACHMENT_ADDED,
        this.activityMetadata(attachment, outcome.originalName),
      );
    }

    const saved = await this.attachmentsRepository.findOne({
      where: { id: attachment.id },
      relations: { file: true, uploadedBy: true },
    });

    return this.toView(saved as EntityAttachment);
  }

  /**
   * Everything picked in a create form — files, links and text — attached as
   * part of creating the parent record. Runs in the caller's transaction so a
   * failed create leaves no attachment rows.
   */
  async attachMany(
    manager: EntityManager,
    input: {
      companyId: string;
      entityType: AttachmentEntityType;
      entityId: string;
      fileIds?: string[];
      links?: AttachmentLinkInputDto[];
      texts?: AttachmentTextInputDto[];
      uploadedById: string;
    },
  ): Promise<void> {
    const items: { payload: AttachmentPayload; label: string | null }[] = [
      ...[...new Set(input.fileIds ?? [])].map((fileId) => ({
        payload: { kind: AttachmentKind.FILE as const, fileId },
        label: null,
      })),
      ...(input.links ?? []).map((link) => ({
        payload: { kind: AttachmentKind.LINK as const, url: link.url.trim() },
        label: link.label?.trim() || null,
      })),
      ...(input.texts ?? []).map((text) => ({
        payload: { kind: AttachmentKind.TEXT as const, text: text.text.trim() },
        label: text.label?.trim() || null,
      })),
    ];

    if (items.length === 0) {
      return;
    }

    if (items.length > MAX_ATTACHMENTS_PER_ENTITY) {
      throw this.limitError(items.length);
    }

    for (const item of items) {
      const outcome = await this.attach(manager, {
        companyId: input.companyId,
        entityType: input.entityType,
        entityId: input.entityId,
        payload: item.payload,
        label: item.label,
        uploadedById: input.uploadedById,
      });

      // One history entry per item actually attached, written in the same
      // transaction as the record and the attachment — a create that fails
      // leaves neither behind.
      if (outcome.created) {
        await this.logTaskActivity(
          manager,
          input.entityType,
          input.entityId,
          input.companyId,
          input.uploadedById,
          TaskActivityAction.ATTACHMENT_ADDED,
          this.activityMetadata(outcome.attachment, outcome.originalName),
        );
      }
    }
  }

  /**
   * Drops every attachment on a record that is being deleted. The files they
   * pointed at are left for the nightly sweep, which removes any that nothing
   * else still uses.
   */
  async removeAllFor(
    manager: EntityManager,
    entityType: AttachmentEntityType,
    entityId: string,
  ): Promise<void> {
    await manager
      .getRepository(EntityAttachment)
      .delete({ entityType, entityId });
  }

  async remove(
    companyId: string,
    entityType: AttachmentEntityType,
    entityId: string,
    attachmentId: string,
    currentUser: RequestUser,
  ): Promise<void> {
    const resolvedId = await this.resolveEntityId(
      companyId,
      entityType,
      entityId,
    );

    const attachment = await this.attachmentsRepository.findOne({
      where: {
        id: attachmentId,
        companyId,
        entityType,
        entityId: resolvedId,
      },
      // The file's name has to be read before the row goes, or the history
      // can only say "an attachment was removed".
      relations: { file: true },
    });

    if (!attachment) {
      throw new NotFoundException('Attachment not found');
    }

    await this.assertMayDelete(companyId, attachment, currentUser);

    const metadata = this.activityMetadata(
      attachment,
      attachment.file?.originalName ?? null,
      attachmentId,
    );

    await this.attachmentsRepository.remove(attachment);

    await this.logTaskActivity(
      this.taskActivityLogsRepository.manager,
      entityType,
      resolvedId,
      companyId,
      currentUser.id,
      TaskActivityAction.ATTACHMENT_REMOVED,
      metadata,
    );

    // The same file can hang off a task and its post. It only leaves storage
    // when the last thing pointing at it lets go.
    if (attachment.fileId) {
      await this.deleteFileIfOrphaned(attachment.fileId);
    }
  }

  /**
   * Files nothing points at any more. Older than a day, so a file uploaded
   * from a form somebody has not submitted yet is left alone.
   */
  async deleteOrphanedFiles(olderThanHours = 24): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanHours * 60 * 60 * 1000);

    const candidates = await this.filesRepository
      .createQueryBuilder('file')
      .where('file.createdAt < :cutoff', { cutoff })
      .limit(500)
      .getMany();

    let deleted = 0;

    for (const file of candidates) {
      if (await this.deleteFileIfOrphaned(file.id)) {
        deleted += 1;
      }
    }

    if (deleted > 0) {
      this.logger.log(`Deleted ${deleted} orphaned files`);
    }

    return deleted;
  }

  private async attach(
    manager: EntityManager,
    input: {
      companyId: string;
      entityType: AttachmentEntityType;
      entityId: string;
      payload: AttachmentPayload;
      label: string | null;
      uploadedById: string;
    },
  ): Promise<AttachOutcome> {
    const repository = manager.getRepository(EntityAttachment);
    const { payload } = input;

    // Posts are shown to the client: a path into the agency's network has no
    // place on one. Tasks, leads, campaigns and the brand profile keep them.
    if (
      input.entityType === AttachmentEntityType.POST &&
      payload.kind === AttachmentKind.LINK &&
      isNetworkPath(payload.url)
    ) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'ATTACHMENT_PATH_NOT_ALLOWED',
        message:
          'A network or drive path cannot be attached to a post. Use a web link, or upload the file.',
      });
    }
    let originalName: string | null = null;

    if (payload.kind === AttachmentKind.FILE) {
      const file = await manager.getRepository(FileEntity).findOne({
        where: { id: payload.fileId, companyId: input.companyId },
      });

      if (!file) {
        throw new NotFoundException('File not found');
      }

      if (file.sizeBytes > MAX_ATTACHMENT_BYTES) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: AttachmentErrorCode.FILE_TOO_LARGE,
          message: 'Attachments are limited to 25MB',
          sizeBytes: file.sizeBytes,
          maxBytes: MAX_ATTACHMENT_BYTES,
        });
      }

      originalName = file.originalName;
    }

    // The same file, or the same link, twice on one record is a double click,
    // not a second attachment.
    if (payload.kind !== AttachmentKind.TEXT) {
      const existing = await repository.findOne({
        where: {
          entityType: input.entityType,
          entityId: input.entityId,
          ...(payload.kind === AttachmentKind.FILE
            ? { fileId: payload.fileId }
            : { url: payload.url }),
        },
      });

      if (existing) {
        return { attachment: existing, created: false, originalName };
      }
    }

    const count = await repository.count({
      where: {
        entityType: input.entityType,
        entityId: input.entityId,
      },
    });

    if (count >= MAX_ATTACHMENTS_PER_ENTITY) {
      throw this.limitError(count + 1);
    }

    const attachment = await repository.save(
      repository.create({
        companyId: input.companyId,
        entityType: input.entityType,
        entityId: input.entityId,
        kind: payload.kind,
        fileId: payload.kind === AttachmentKind.FILE ? payload.fileId : null,
        url: payload.kind === AttachmentKind.LINK ? payload.url : null,
        text: payload.kind === AttachmentKind.TEXT ? payload.text : null,
        label: input.label,
        uploadedById: input.uploadedById,
      }),
    );

    return { attachment, created: true, originalName };
  }

  /**
   * What the history keeps about an attachment: enough to name it after it is
   * gone — the file's name, the label — and nothing of its content. A link's
   * address and a note's text are deliberately left out.
   */
  private activityMetadata(
    attachment: EntityAttachment,
    originalName: string | null,
    attachmentId: string = attachment.id,
  ): Record<string, unknown> {
    return {
      attachmentId,
      kind: attachment.kind,
      ...(attachment.fileId ? { fileId: attachment.fileId } : {}),
      ...(attachment.kind === AttachmentKind.FILE && originalName
        ? { originalName }
        : {}),
      ...(attachment.label ? { label: attachment.label } : {}),
    };
  }

  /** Exactly one of file, link or text — anything else is a malformed request. */
  private payloadFrom(dto: CreateAttachmentDto): AttachmentPayload {
    const fileId = dto.fileId;
    const url = dto.url?.trim();
    const text = dto.text?.trim();

    const given = [fileId, url, text].filter(Boolean).length;

    if (given !== 1) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: AttachmentErrorCode.ATTACHMENT_PAYLOAD_INVALID,
        message: 'Send exactly one of fileId, url or text',
      });
    }

    if (fileId) {
      return { kind: AttachmentKind.FILE, fileId };
    }

    if (url) {
      return { kind: AttachmentKind.LINK, url };
    }

    return { kind: AttachmentKind.TEXT, text: text as string };
  }

  /**
   * The brand profile has one row per client and no id in its URL, so the
   * route passes the company and the row is looked up here.
   */
  private async resolveEntityId(
    companyId: string,
    entityType: AttachmentEntityType,
    entityId: string,
  ): Promise<string> {
    if (entityType === AttachmentEntityType.BRAND_PROFILE) {
      const profile = await this.brandProfilesRepository.findOne({
        where: { companyId },
      });

      if (!profile) {
        throw new NotFoundException('This client has no brand profile yet');
      }

      return profile.id;
    }

    const exists = await this.parentExists(companyId, entityType, entityId);

    if (!exists) {
      throw new NotFoundException('Record not found');
    }

    return entityId;
  }

  private async parentExists(
    companyId: string,
    entityType: AttachmentEntityType,
    entityId: string,
  ): Promise<boolean> {
    const where = { id: entityId, companyId };

    switch (entityType) {
      case AttachmentEntityType.TASK:
        return (await this.tasksRepository.count({ where })) > 0;
      case AttachmentEntityType.POST:
        return (await this.postsRepository.count({ where })) > 0;
      case AttachmentEntityType.CAMPAIGN:
        return (await this.campaignsRepository.count({ where })) > 0;
      case AttachmentEntityType.LEAD:
        return (await this.leadsRepository.count({ where })) > 0;
      default:
        return false;
    }
  }

  /**
   * The person who attached it can take it back; so can an account manager
   * or a platform admin, who are the people asked to remove something that
   * should not have been shared.
   */
  private async assertMayDelete(
    companyId: string,
    attachment: EntityAttachment,
    currentUser: RequestUser,
  ): Promise<void> {
    if (
      attachment.uploadedById === currentUser.id ||
      currentUser.platformRole === PlatformRole.SUPER_ADMIN ||
      currentUser.platformRole === PlatformRole.AGENCY_ADMIN
    ) {
      return;
    }

    const roles = await this.membershipsService.findActiveMembershipRoles(
      currentUser.id,
      companyId,
    );

    if (
      roles.includes(CompanyMembershipRole.ACCOUNT_MANAGER) ||
      roles.includes(CompanyMembershipRole.SUPPORTER)
    ) {
      return;
    }

    throw new ForbiddenException(
      'Only the person who attached this file, or an account manager, can remove it',
    );
  }

  /** True when the file was actually deleted. */
  private async deleteFileIfOrphaned(fileId: string): Promise<boolean> {
    const [attachments, legacyTaskAttachments, postAssets] = await Promise.all([
      this.attachmentsRepository.count({ where: { fileId } }),
      this.taskAttachmentsRepository.count({ where: { fileId } }),
      this.postAssetsRepository.count({ where: { fileId } }),
    ]);

    if (attachments + legacyTaskAttachments + postAssets > 0) {
      return false;
    }

    const file = await this.filesRepository.findOne({ where: { id: fileId } });

    if (!file) {
      return false;
    }

    try {
      await this.storageService.deleteObject(file.storageKey);
    } catch (error) {
      // A file the bucket has already lost should still leave the database.
      this.logger.warn(
        `Could not delete ${file.storageKey} from storage: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    await this.filesRepository.remove(file);

    return true;
  }

  private async logTaskActivity(
    manager: EntityManager,
    entityType: AttachmentEntityType,
    entityId: string,
    companyId: string,
    userId: string,
    action: TaskActivityAction,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (entityType !== AttachmentEntityType.TASK) {
      return;
    }

    const repository = manager.getRepository(TaskActivityLog);

    await repository.save(
      repository.create({
        companyId,
        taskId: entityId,
        userId,
        action,
        metadata,
      }),
    );
  }

  private limitError(count: number) {
    return new UnprocessableEntityException({
      statusCode: 422,
      error: 'Unprocessable Entity',
      code: AttachmentErrorCode.ATTACHMENT_LIMIT,
      message: `A record can hold ${MAX_ATTACHMENTS_PER_ENTITY} attachments`,
      attempted: count,
      max: MAX_ATTACHMENTS_PER_ENTITY,
    });
  }

  private toView(attachment: EntityAttachment) {
    return {
      id: attachment.id,
      kind: attachment.kind,
      entityType: attachment.entityType,
      entityId: attachment.entityId,
      label: attachment.label,
      url: attachment.url,
      text: attachment.text,
      uploadedById: attachment.uploadedById,
      uploadedBy: attachment.uploadedBy
        ? {
            id: attachment.uploadedBy.id,
            fullName: attachment.uploadedBy.fullName,
          }
        : null,
      createdAt: attachment.createdAt,
      file: attachment.file
        ? {
            id: attachment.file.id,
            originalName: attachment.file.originalName,
            mimeType: attachment.file.mimeType,
            size: attachment.file.sizeBytes,
          }
        : null,
    };
  }

  /** Used by the create paths to reject a silly number of ids early. */
  static assertFileIdCount(fileIds: string[] | undefined): void {
    if (fileIds && fileIds.length > MAX_ATTACHMENTS_PER_ENTITY) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: AttachmentErrorCode.ATTACHMENT_LIMIT,
        message: `A record can hold ${MAX_ATTACHMENTS_PER_ENTITY} attachments`,
        attempted: fileIds.length,
        max: MAX_ATTACHMENTS_PER_ENTITY,
      });
    }
  }
}
