import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { CreateResponsibilityAreaDto } from './dto/create-responsibility-area.dto';
import { FindResponsibilityAreasQueryDto } from './dto/find-responsibility-areas-query.dto';
import { UpdateResponsibilityAreaDto } from './dto/update-responsibility-area.dto';
import { ResponsibilityArea } from './entities/responsibility-area.entity';
import {
  CUSTOM_SERVICE_AREA,
  SERVICE_AREA_CATALOGUE,
  ServiceAreaKey,
  findServiceArea,
} from './service-area-catalogue';

type AreaIdentity = {
  areaKey: ServiceAreaKey | null;
  name: string;
};

@Injectable()
export class ResponsibilityAreasService {
  constructor(
    @InjectRepository(ResponsibilityArea)
    private readonly areasRepository: Repository<ResponsibilityArea>,
  ) {}

  async create(
    companyId: string,
    dto: CreateResponsibilityAreaDto,
    currentUser: RequestUser,
  ): Promise<ResponsibilityArea> {
    const { areaKey, name } = this.identityFor(dto.areaKey, dto.name);

    await this.assertNameAvailable(companyId, name);

    if (areaKey) {
      await this.assertKeyAvailable(companyId, areaKey);
    }

    const area = this.areasRepository.create({
      companyId,
      name,
      areaKey,
      description: this.cleanOptionalString(dto.description),
      sortOrder: dto.sortOrder ?? 0,
      isActive: dto.isActive ?? true,
      createdById: currentUser.id,
      updatedById: currentUser.id,
    });

    return this.areasRepository.save(area);
  }

  async findAll(companyId: string, query: FindResponsibilityAreasQueryDto) {
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;

    const qb = this.areasRepository
      .createQueryBuilder('area')
      .where('area.companyId = :companyId', { companyId });

    if (query.isActive !== undefined) {
      qb.andWhere('area.isActive = :isActive', { isActive: query.isActive });
    }

    if (query.search) {
      const search = `%${query.search.trim()}%`;

      qb.andWhere(
        new Brackets((innerQb) => {
          innerQb
            .where('area.name ILIKE :search', { search })
            .orWhere('area.description ILIKE :search', { search });
        }),
      );
    }

    qb.orderBy('area.sortOrder', 'ASC')
      .addOrderBy('area.name', 'ASC')
      .take(limit)
      .skip(offset);

    const [items, total] = await qb.getManyAndCount();

    return { items, total, limit, offset };
  }

  async findOne(
    companyId: string,
    areaId: string,
  ): Promise<ResponsibilityArea> {
    const area = await this.areasRepository.findOne({
      where: { id: areaId, companyId },
    });

    if (!area) {
      throw new NotFoundException('Responsibility area not found');
    }

    return area;
  }

  async update(
    companyId: string,
    areaId: string,
    dto: UpdateResponsibilityAreaDto,
    currentUser: RequestUser,
  ): Promise<ResponsibilityArea> {
    const area = await this.findOne(companyId, areaId);

    if (dto.areaKey !== undefined || dto.name !== undefined) {
      // Re-picking from the dropdown, or renaming: either way the pair is
      // worked out the same way a create does, from what the area has now.
      const identity =
        dto.areaKey !== undefined
          ? this.identityFor(dto.areaKey, dto.name ?? undefined, area.name)
          : this.identityFor(
              area.areaKey ?? CUSTOM_SERVICE_AREA,
              dto.name,
              area.name,
            );

      if (identity.name.toLowerCase() !== area.name.toLowerCase()) {
        await this.assertNameAvailable(companyId, identity.name, areaId);
      }

      if (identity.areaKey && identity.areaKey !== area.areaKey) {
        await this.assertKeyAvailable(companyId, identity.areaKey, areaId);
      }

      area.name = identity.name;
      area.areaKey = identity.areaKey;
    }

    if (dto.description !== undefined) {
      area.description = this.cleanOptionalString(dto.description);
    }

    if (dto.sortOrder !== undefined) {
      area.sortOrder = dto.sortOrder;
    }

    if (dto.isActive !== undefined) {
      area.isActive = dto.isActive;
    }

    area.updatedById = currentUser.id;

    return this.areasRepository.save(area);
  }

  /**
   * All active areas for a company, ordered for grid rendering.
   * Unpaginated on purpose — the matrix needs every row.
   */
  async listActiveForMatrix(companyId: string): Promise<ResponsibilityArea[]> {
    return this.areasRepository.find({
      where: { companyId, isActive: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  /**
   * Returns the subset of the given ids that exist within the company.
   * Used for fast, aggregated validation of bulk payloads.
   */
  async findExistingIds(
    companyId: string,
    areaIds: string[],
  ): Promise<Set<string>> {
    if (areaIds.length === 0) {
      return new Set();
    }

    const rows = await this.areasRepository
      .createQueryBuilder('area')
      .select('area.id', 'id')
      .where('area.companyId = :companyId', { companyId })
      .andWhere('area.id IN (:...areaIds)', { areaIds })
      .getRawMany<{ id: string }>();

    return new Set(rows.map((row) => row.id));
  }

  async remove(companyId: string, areaId: string): Promise<{ success: true }> {
    const area = await this.findOne(companyId, areaId);

    // Assignments for this area are removed via ON DELETE CASCADE.
    await this.areasRepository.remove(area);

    return { success: true };
  }

  private async assertNameAvailable(
    companyId: string,
    name: string,
    excludeAreaId?: string,
  ): Promise<void> {
    const qb = this.areasRepository
      .createQueryBuilder('area')
      .where('area.companyId = :companyId', { companyId })
      .andWhere('LOWER(area.name) = LOWER(:name)', { name });

    if (excludeAreaId) {
      qb.andWhere('area.id != :excludeAreaId', { excludeAreaId });
    }

    const existing = await qb.getOne();

    if (existing) {
      throw new ConflictException(
        `A responsibility area named "${name}" already exists`,
      );
    }
  }

  /**
   * The dropdown for the area name: every listed service area, with whether
   * this client already has it — an area can only exist once per client —
   * and OTHER last, for a name the list does not have.
   */
  async listOptions(companyId: string) {
    const areas = await this.areasRepository.find({ where: { companyId } });

    const byKey = new Map(
      areas
        .filter((area) => area.areaKey)
        .map((area) => [area.areaKey as string, area]),
    );

    return [
      ...SERVICE_AREA_CATALOGUE.map((definition) => {
        const existing = byKey.get(definition.key);

        return {
          key: definition.key,
          name: definition.name,
          nameAr: definition.nameAr,
          inUse: Boolean(existing),
          areaId: existing?.id ?? null,
          custom: false,
        };
      }),
      {
        key: CUSTOM_SERVICE_AREA,
        name: 'Other',
        nameAr: 'أخرى',
        inUse: false,
        areaId: null,
        custom: true,
      },
    ];
  }

  /**
   * A listed area is named by the list; OTHER, or no key at all for clients
   * that have not moved to the dropdown, is named by what was typed. A name
   * sent with a listed area must agree with the list rather than quietly
   * losing to it.
   */
  private identityFor(
    areaKey: string | undefined,
    name: string | undefined,
    currentName?: string,
  ): AreaIdentity {
    const listed = findServiceArea(areaKey);

    if (listed) {
      const typed = name?.trim();

      if (
        typed &&
        typed.toLowerCase() !== listed.name.toLowerCase() &&
        typed.toLowerCase() !== currentName?.toLowerCase()
      ) {
        throw new BadRequestException(
          `"${listed.name}" is named by the list. Choose ${CUSTOM_SERVICE_AREA} to type your own name.`,
        );
      }

      return { areaKey: listed.key, name: listed.name };
    }

    const typed = (name ?? currentName)?.trim();

    if (!typed || typed.length < 2) {
      throw new BadRequestException(
        'Type a name for the area — it is not one of the listed ones',
      );
    }

    return { areaKey: null, name: typed };
  }

  private async assertKeyAvailable(
    companyId: string,
    areaKey: string,
    excludeAreaId?: string,
  ): Promise<void> {
    const qb = this.areasRepository
      .createQueryBuilder('area')
      .where('area.companyId = :companyId', { companyId })
      .andWhere('area.areaKey = :areaKey', { areaKey });

    if (excludeAreaId) {
      qb.andWhere('area.id != :excludeAreaId', { excludeAreaId });
    }

    const existing = await qb.getOne();

    if (existing) {
      throw new ConflictException(
        `Another responsibility area already uses the key "${areaKey}"`,
      );
    }
  }

  private cleanOptionalString(value?: string): string | null {
    if (value === undefined) {
      return null;
    }

    const cleaned = value.trim();

    return cleaned.length > 0 ? cleaned : null;
  }
}
