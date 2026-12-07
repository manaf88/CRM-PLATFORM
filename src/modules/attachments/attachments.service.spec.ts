import {
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { RequestUser } from '../auth/types/request-user.type';
import { MembershipsService } from '../memberships/memberships.service';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { StorageService } from '../files/storage.service';
import { PlatformRole } from '../users/enums/platform-role.enum';
import {
  AttachmentsService,
  MAX_ATTACHMENTS_PER_ENTITY,
} from './attachments.service';
import { TaskActivityLog } from '../tasks/entities/task-activity-log.entity';
import { EntityAttachment } from './entities/entity-attachment.entity';
import { AttachmentEntityType } from './enums/attachment-entity-type.enum';

/**
 * The rules that stop the attachments feature turning into a dumping ground,
 * and the one that decides who may take a file back down.
 */
describe('AttachmentsService', () => {
  const COMPANY = 'company-1';
  const TASK = 'task-1';

  const user = (id: string, platformRole = PlatformRole.USER): RequestUser => ({
    id,
    email: `${id}@example.com`,
    fullName: id,
    platformRole,
  });

  const build = (options: {
    fileSizeBytes?: number;
    existingCount?: number;
    existingAttachment?: Partial<EntityAttachment> | null;
    roles?: CompanyMembershipRole[];
    otherReferences?: number;
    alreadyAttached?: Partial<EntityAttachment>;
  }) => {
    const saved: Partial<EntityAttachment>[] = [];
    const logged: { action: string; metadata: Record<string, unknown> }[] = [];
    const removed: Partial<EntityAttachment>[] = [];
    const deletedKeys: string[] = [];

    const attachmentsRepository = {
      manager: {} as never,
      findOne: () => Promise.resolve(options.existingAttachment ?? null),
      count: () => Promise.resolve(options.otherReferences ?? 0),
      remove: (row: Partial<EntityAttachment>) => {
        removed.push(row);

        return Promise.resolve(row);
      },
    };

    const transactionRepository = {
      findOne: () => Promise.resolve(options.alreadyAttached ?? null),
      count: () => Promise.resolve(options.existingCount ?? 0),
      create: (row: Partial<EntityAttachment>) => row,
      save: (row: Partial<EntityAttachment>) => {
        saved.push(row);

        return Promise.resolve({ ...row, id: 'new-attachment' });
      },
    };

    const filesRepository = {
      findOne: () =>
        Promise.resolve({
          id: 'file-1',
          companyId: COMPANY,
          sizeBytes: options.fileSizeBytes ?? 1024,
          storageKey: 'companies/x/file.png',
          originalName: 'logo.png',
        }),
      count: () => Promise.resolve(0),
      remove: () => Promise.resolve({}),
      createQueryBuilder: () => ({
        where: () => ({
          limit: () => ({ getMany: () => Promise.resolve([]) }),
        }),
      }),
    };

    const activityRepository = {
      create: (row: { action: string; metadata: Record<string, unknown> }) =>
        row,
      save: (row: { action: string; metadata: Record<string, unknown> }) => {
        logged.push(row);

        return Promise.resolve(row);
      },
    };

    const manager = {
      getRepository: (entity: unknown) =>
        entity === EntityAttachment
          ? transactionRepository
          : entity === TaskActivityLog
            ? activityRepository
            : filesRepository,
    };

    const zero = { count: () => Promise.resolve(0) };

    const membershipsService = {
      findActiveMembershipRoles: () => Promise.resolve(options.roles ?? []),
    };

    const storageService = {
      deleteObject: (key: string) => {
        deletedKeys.push(key);

        return Promise.resolve();
      },
    };

    const service = new AttachmentsService(
      attachmentsRepository as never,
      filesRepository as never,
      { count: () => Promise.resolve(1) } as never, // tasks
      zero as never, // posts
      zero as never, // campaigns
      zero as never, // leads
      zero as never, // brand profiles
      zero as never, // legacy task attachments
      zero as never, // post assets
      { ...activityRepository, manager } as never,
      membershipsService as unknown as MembershipsService,
      storageService as unknown as StorageService,
    );

    return { service, manager, saved, removed, deletedKeys, logged };
  };

  describe('limits', () => {
    it('refuses a file over 25MB', async () => {
      const { service, manager } = build({
        fileSizeBytes: 30 * 1024 * 1024,
      });

      await expect(
        service.attachMany(manager as never, {
          companyId: COMPANY,
          entityType: AttachmentEntityType.TASK,
          entityId: TASK,
          fileIds: ['file-1'],
          uploadedById: 'user-1',
        }),
      ).rejects.toMatchObject({
        response: { code: 'FILE_TOO_LARGE' },
      });
    });

    it('refuses the twenty-first attachment', async () => {
      const { service, manager } = build({
        existingCount: MAX_ATTACHMENTS_PER_ENTITY,
      });

      await expect(
        service.attachMany(manager as never, {
          companyId: COMPANY,
          entityType: AttachmentEntityType.TASK,
          entityId: TASK,
          fileIds: ['file-1'],
          uploadedById: 'user-1',
        }),
      ).rejects.toMatchObject({
        response: { code: 'ATTACHMENT_LIMIT' },
      });
    });

    it('accepts a file inside both limits', async () => {
      const { service, manager, saved } = build({ existingCount: 3 });

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        fileIds: ['file-1'],
        uploadedById: 'user-1',
      });

      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        fileId: 'file-1',
      });
    });

    it('rejects a create carrying more files than a record can hold', () => {
      expect(() =>
        AttachmentsService.assertFileIdCount(
          Array.from({ length: 21 }, (_, index) => `file-${index}`),
        ),
      ).toThrow(UnprocessableEntityException);
    });
  });

  describe('links and text beside the files', () => {
    it('stores a link and a note as their own kinds', async () => {
      const { service, manager, saved } = build({});

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        links: [{ url: ' https://drive.example.com/brief ', label: 'Brief' }],
        texts: [{ text: 'Client wants the logo bigger' }],
        uploadedById: 'user-1',
      });

      expect(saved).toEqual([
        expect.objectContaining({
          kind: 'LINK',
          url: 'https://drive.example.com/brief',
          fileId: null,
          label: 'Brief',
        }),
        expect.objectContaining({
          kind: 'TEXT',
          text: 'Client wants the logo bigger',
          fileId: null,
          url: null,
        }),
      ]);
    });

    it('stores shared-drive paths exactly as typed, only trimmed', async () => {
      const { service, manager, saved, logged } = build({});
      const paths = [
        'Z:\\01 - New Server\\Kirby\\Moe\\Dec R',
        '\\\\server\\shared\\folder\\file.pdf',
        'Z:\\عملاء\\تصميم\\شعار.png',
      ];

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        links: paths.map((url) => ({ url: `  ${url} ` })),
        uploadedById: 'user-1',
      });

      expect(saved.map((row) => [row.kind, row.url])).toEqual(
        paths.map((url) => ['LINK', url]),
      );
      // A path, like an address, never goes into the history.
      expect(JSON.stringify(logged)).not.toContain('server');
      expect(JSON.stringify(logged)).not.toContain('Kirby');
    });

    it('counts links and text towards the twenty', async () => {
      const { service, manager } = build({});

      await expect(
        service.attachMany(manager as never, {
          companyId: COMPANY,
          entityType: AttachmentEntityType.TASK,
          entityId: TASK,
          fileIds: Array.from({ length: 10 }, (_, i) => `file-${i}`),
          links: Array.from({ length: 11 }, (_, i) => ({
            url: `https://example.com/${i}`,
          })),
          uploadedById: 'user-1',
        }),
      ).rejects.toMatchObject({ response: { code: 'ATTACHMENT_LIMIT' } });
    });

    it('refuses a request carrying a file and a link at once', async () => {
      const { service } = build({});

      await expect(
        service.add(
          COMPANY,
          AttachmentEntityType.TASK,
          TASK,
          { fileId: 'file-1', url: 'https://example.com' },
          user('jessika'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'ATTACHMENT_PAYLOAD_INVALID' },
      });
    });

    it('refuses a network path on a post, which the client sees', async () => {
      const { service, manager, saved } = build({});

      for (const url of [
        'Z:\\Clients\\brief.pdf',
        '\\\\server\\share\\brief.pdf',
      ]) {
        await expect(
          service.attachMany(manager as never, {
            companyId: COMPANY,
            entityType: AttachmentEntityType.POST,
            entityId: 'post-1',
            links: [{ url }],
            uploadedById: 'user-1',
          }),
        ).rejects.toMatchObject({
          response: { code: 'ATTACHMENT_PATH_NOT_ALLOWED' },
        });
      }

      expect(saved).toHaveLength(0);
    });

    it('still keeps network paths on tasks', async () => {
      const { service, manager, saved } = build({});

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        links: [{ url: 'Z:\\Clients\\brief.pdf' }],
        uploadedById: 'user-1',
      });

      expect(saved).toHaveLength(1);
    });

    it('refuses a request carrying nothing', async () => {
      const { service } = build({});

      await expect(
        service.add(
          COMPANY,
          AttachmentEntityType.TASK,
          TASK,
          { label: 'Just a label' },
          user('jessika'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'ATTACHMENT_PAYLOAD_INVALID' },
      });
    });
  });

  describe('who may remove a file', () => {
    const attachment = {
      id: 'attachment-1',
      companyId: COMPANY,
      entityType: AttachmentEntityType.TASK,
      entityId: TASK,
      fileId: 'file-1',
      uploadedById: 'jessika',
    };

    it('lets the person who attached it', async () => {
      const { service, removed } = build({
        existingAttachment: attachment,
      });

      await service.remove(
        COMPANY,
        AttachmentEntityType.TASK,
        TASK,
        'attachment-1',
        user('jessika'),
      );

      expect(removed).toHaveLength(1);
    });

    it('lets an account manager clean up a file they did not attach', async () => {
      const { service, removed } = build({
        existingAttachment: attachment,
        roles: [CompanyMembershipRole.ACCOUNT_MANAGER],
      });

      await service.remove(
        COMPANY,
        AttachmentEntityType.TASK,
        TASK,
        'attachment-1',
        user('maria'),
      );

      expect(removed).toHaveLength(1);
    });

    it('stops a designer removing a file they did not attach', async () => {
      const { service } = build({
        existingAttachment: attachment,
        roles: [CompanyMembershipRole.DESIGNER],
      });

      await expect(
        service.remove(
          COMPANY,
          AttachmentEntityType.TASK,
          TASK,
          'attachment-1',
          user('yasin'),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets an agency admin remove anything', async () => {
      const { service, removed } = build({
        existingAttachment: attachment,
        roles: [],
      });

      await service.remove(
        COMPANY,
        AttachmentEntityType.TASK,
        TASK,
        'attachment-1',
        user('admin', PlatformRole.AGENCY_ADMIN),
      );

      expect(removed).toHaveLength(1);
    });
  });

  describe('the underlying file', () => {
    const attachment = {
      id: 'attachment-1',
      companyId: COMPANY,
      entityType: AttachmentEntityType.TASK,
      entityId: TASK,
      fileId: 'file-1',
      uploadedById: 'jessika',
    };

    it('is left alone while something else still points at it', async () => {
      const { service, deletedKeys } = build({
        existingAttachment: attachment,
        otherReferences: 1,
      });

      await service.remove(
        COMPANY,
        AttachmentEntityType.TASK,
        TASK,
        'attachment-1',
        user('jessika'),
      );

      expect(deletedKeys).toEqual([]);
    });

    it('goes when the last reference does', async () => {
      const { service, deletedKeys } = build({
        existingAttachment: attachment,
        otherReferences: 0,
      });

      await service.remove(
        COMPANY,
        AttachmentEntityType.TASK,
        TASK,
        'attachment-1',
        user('jessika'),
      );

      expect(deletedKeys).toEqual(['companies/x/file.png']);
    });
  });
  describe('the task history', () => {
    it('logs every item attached while creating a task, by name', async () => {
      const { service, manager, logged } = build({});

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        fileIds: ['file-1'],
        links: [
          { url: 'https://drive.example.com/secret-folder', label: 'Brief' },
        ],
        texts: [{ text: 'Confidential pricing note', label: 'Note' }],
        uploadedById: 'jessika',
      });

      expect(logged.map((entry) => entry.action)).toEqual([
        'ATTACHMENT_ADDED',
        'ATTACHMENT_ADDED',
        'ATTACHMENT_ADDED',
      ]);
      expect(logged[0].metadata).toMatchObject({
        kind: 'FILE',
        originalName: 'logo.png',
      });
      expect(logged[1].metadata).toMatchObject({
        kind: 'LINK',
        label: 'Brief',
      });
      expect(logged[2].metadata).toMatchObject({ kind: 'TEXT', label: 'Note' });

      // Never the address of a link or the words of a note.
      const everything = JSON.stringify(logged);

      expect(everything).not.toContain('secret-folder');
      expect(everything).not.toContain('Confidential pricing note');
    });

    it('does not log a second "added" for something already attached', async () => {
      const { service, manager, logged } = build({
        alreadyAttached: {
          id: 'existing',
          kind: 'FILE' as never,
          fileId: 'file-1',
        },
      });

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.TASK,
        entityId: TASK,
        fileIds: ['file-1'],
        uploadedById: 'jessika',
      });

      expect(logged).toEqual([]);
    });

    it('keeps the file name when the attachment is removed', async () => {
      const { service, logged } = build({
        existingAttachment: {
          id: 'attachment-1',
          companyId: COMPANY,
          entityType: AttachmentEntityType.TASK,
          entityId: TASK,
          kind: 'FILE' as never,
          fileId: 'file-1',
          label: 'Logo pack',
          uploadedById: 'jessika',
          file: { originalName: 'logo.png' } as never,
        },
        otherReferences: 1,
      });

      await service.remove(
        COMPANY,
        AttachmentEntityType.TASK,
        TASK,
        'attachment-1',
        user('jessika'),
      );

      expect(logged).toEqual([
        expect.objectContaining({
          action: 'ATTACHMENT_REMOVED',
          metadata: {
            attachmentId: 'attachment-1',
            kind: 'FILE',
            fileId: 'file-1',
            originalName: 'logo.png',
            label: 'Logo pack',
          },
        }),
      ]);
    });

    it('writes no task history for other records', async () => {
      const { service, manager, logged } = build({});

      await service.attachMany(manager as never, {
        companyId: COMPANY,
        entityType: AttachmentEntityType.LEAD,
        entityId: 'lead-1',
        fileIds: ['file-1'],
        uploadedById: 'jessika',
      });

      expect(logged).toEqual([]);
    });
  });
});
