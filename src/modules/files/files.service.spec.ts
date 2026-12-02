import { NotFoundException } from '@nestjs/common';

import { RequestUser } from '../auth/types/request-user.type';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { FilesService } from './files.service';

/**
 * Who may read a client's file. The agency's people may read any of them;
 * the client's own people only the files on posts that were shown to them.
 */
describe('FilesService — who may read a file', () => {
  const COMPANY = 'company-1';
  const FILE = 'file-1';

  const user = (id: string, platformRole = PlatformRole.USER): RequestUser => ({
    id,
    email: `${id}@example.com`,
    fullName: id,
    platformRole,
  });

  const build = (input: {
    roles: CompanyMembershipRole[];
    onVisiblePost?: boolean;
    exists?: boolean;
  }) => {
    const queries: unknown[][] = [];

    const repository = {
      findOne: () =>
        Promise.resolve(
          input.exists === false
            ? null
            : {
                id: FILE,
                companyId: COMPANY,
                storageKey: 'companies/x/brief.pdf',
                originalName: 'brief.pdf',
                mimeType: 'application/pdf',
              },
        ),
      query: (_sql: string, params: unknown[]) => {
        queries.push(params);

        return Promise.resolve(input.onVisiblePost ? [{ '?column?': 1 }] : []);
      },
    };

    const storage = {
      getSignedDownloadUrl: () => Promise.resolve('https://signed.example/x'),
    };

    const memberships = {
      isClientOnlyMember: (user: RequestUser) =>
        Promise.resolve(
          user.platformRole === PlatformRole.USER &&
            input.roles.length > 0 &&
            input.roles.every(
              (role) =>
                role === CompanyMembershipRole.CLIENT_OWNER ||
                role === CompanyMembershipRole.CLIENT_REVIEWER,
            ),
        ),
    };

    return {
      service: new FilesService(
        repository as never,
        storage as never,
        memberships as never,
      ),
      queries,
    };
  };

  it('lets the agency read any file of the client', async () => {
    const { service, queries } = build({
      roles: [CompanyMembershipRole.DESIGNER],
    });

    await expect(
      service.getDownloadUrl(COMPANY, FILE, 'attachment', user('yasin')),
    ).resolves.toMatchObject({ url: 'https://signed.example/x' });
    // No need to look for a post: staff are not limited to them.
    expect(queries).toEqual([]);
  });

  it('lets platform admins read any file', async () => {
    const { service } = build({ roles: [] });

    await expect(
      service.findOne(COMPANY, FILE, user('admin', PlatformRole.AGENCY_ADMIN)),
    ).resolves.toMatchObject({ id: FILE });
  });

  it('lets a client read a file on a post shown to them', async () => {
    const { service, queries } = build({
      roles: [CompanyMembershipRole.CLIENT_REVIEWER],
      onVisiblePost: true,
    });

    await expect(
      service.getDownloadUrl(COMPANY, FILE, 'inline', user('client')),
    ).resolves.toMatchObject({ disposition: 'inline' });
    expect(queries).toEqual([[COMPANY, FILE]]);
  });

  it('hides every other file from a client, as if it did not exist', async () => {
    for (const role of [
      CompanyMembershipRole.CLIENT_OWNER,
      CompanyMembershipRole.CLIENT_REVIEWER,
    ]) {
      const { service } = build({ roles: [role], onVisiblePost: false });

      await expect(
        service.getDownloadUrl(COMPANY, FILE, 'attachment', user('client')),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.findOne(COMPANY, FILE, user('client')),
      ).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('treats somebody with an agency role on the client as agency', async () => {
    const { service } = build({
      roles: [
        CompanyMembershipRole.CLIENT_OWNER,
        CompanyMembershipRole.ACCOUNT_MANAGER,
      ],
      onVisiblePost: false,
    });

    await expect(
      service.findOne(COMPANY, FILE, user('both')),
    ).resolves.toMatchObject({ id: FILE });
  });

  it('still answers 404 for a file that does not exist', async () => {
    const { service } = build({
      roles: [CompanyMembershipRole.DESIGNER],
      exists: false,
    });

    await expect(
      service.findOne(COMPANY, FILE, user('yasin')),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
