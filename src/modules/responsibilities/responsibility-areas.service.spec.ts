import { BadRequestException } from '@nestjs/common';

import { RequestUser } from '../auth/types/request-user.type';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { ResponsibilityArea } from './entities/responsibility-area.entity';
import { ResponsibilityAreasService } from './responsibility-areas.service';
import { SERVICE_AREA_CATALOGUE } from './service-area-catalogue';

/**
 * The area name is picked from a list. A listed area is named by the list;
 * OTHER is named by what was typed.
 */
describe('ResponsibilityAreasService — area name dropdown', () => {
  const COMPANY = 'company-1';
  const MARIA: RequestUser = {
    id: 'maria',
    email: 'maria@example.com',
    fullName: 'Maria',
    platformRole: PlatformRole.USER,
  };

  const build = (existing: Partial<ResponsibilityArea>[] = []) => {
    const saved: Partial<ResponsibilityArea>[] = [];

    const queryBuilder = {
      where: () => queryBuilder,
      andWhere: () => queryBuilder,
      getOne: () => Promise.resolve(null),
    };

    const repository = {
      find: () => Promise.resolve(existing),
      findOne: () => Promise.resolve(existing[0] ?? null),
      create: (row: Partial<ResponsibilityArea>) => row,
      save: (row: Partial<ResponsibilityArea>) => {
        saved.push(row);

        return Promise.resolve(row);
      },
      createQueryBuilder: () => queryBuilder,
    };

    return {
      service: new ResponsibilityAreasService(repository as never),
      saved,
    };
  };

  it('offers every listed area, then OTHER, and marks what the client has', async () => {
    const { service } = build([
      { id: 'area-1', areaKey: 'DESIGN', name: 'Design' },
    ]);

    const options = await service.listOptions(COMPANY);

    expect(options.map((option) => option.key)).toEqual([
      ...SERVICE_AREA_CATALOGUE.map((area) => area.key),
      'OTHER',
    ]);
    expect(options.find((option) => option.key === 'DESIGN')).toMatchObject({
      inUse: true,
      areaId: 'area-1',
      nameAr: 'التصميم',
    });
    expect(options.find((option) => option.key === 'REELS')?.inUse).toBe(false);
  });

  it('names a listed area from the list', async () => {
    const { service, saved } = build();

    await service.create(COMPANY, { areaKey: 'PHOTO_SHOOT' as never }, MARIA);

    expect(saved[0]).toMatchObject({
      areaKey: 'PHOTO_SHOOT',
      name: 'Photo Shoot',
    });
  });

  it('refuses a typed name that contradicts the list', async () => {
    const { service } = build();

    await expect(
      service.create(
        COMPANY,
        { areaKey: 'DESIGN' as never, name: 'Video' },
        MARIA,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('takes the typed name for OTHER, with no key', async () => {
    const { service, saved } = build();

    await service.create(COMPANY, { areaKey: 'OTHER', name: 'Events' }, MARIA);

    expect(saved[0]).toMatchObject({ areaKey: null, name: 'Events' });
  });

  it('needs a name for OTHER', async () => {
    const { service } = build();

    await expect(
      service.create(COMPANY, { areaKey: 'OTHER' }, MARIA),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
