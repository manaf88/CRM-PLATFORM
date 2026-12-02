import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import * as argon2 from 'argon2';

import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { MembershipsService } from '../memberships/memberships.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User } from './entities/user.entity';
import { PlatformRole } from './enums/platform-role.enum';
import { UserStatus } from './enums/user-status.enum';

type CreateUserInput = {
  email: string;
  fullName: string;
  passwordHash: string;
  platformRole?: PlatformRole;
};

/** An employee together with the clients they currently work on. */
/**
 * Who a person is to the agency. A CLIENT is somebody whose only memberships
 * are client-side roles; everybody else — admins, anybody holding an agency
 * role anywhere, and a new hire not yet put on any client — is an EMPLOYEE.
 */
export type UserType = 'EMPLOYEE' | 'CLIENT';

export type UserTypeFilter = 'employees' | 'clients' | 'all';

const CLIENT_ROLES: string[] = [
  CompanyMembershipRole.CLIENT_OWNER,
  CompanyMembershipRole.CLIENT_REVIEWER,
];

export type EmployeeView = {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole;
  status: UserStatus;
  userType: UserType;
  createdAt: Date;
  clients: Array<{
    membershipId: string;
    companyId: string;
    companyName: string;
    /** Primary role — kept for existing callers. Prefer `roles`. */
    role: string;
    /** Every role this employee holds on that client. */
    roles: string[];
  }>;
};

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly membershipsService: MembershipsService,
  ) {}

  normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  async create(input: CreateUserInput): Promise<User> {
    const email = this.normalizeEmail(input.email);

    const existingUser = await this.usersRepository.findOne({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('Email is already registered');
    }

    const user = this.usersRepository.create({
      email,
      fullName: input.fullName.trim(),
      passwordHash: input.passwordHash,
      refreshTokenHash: null,
      ...(input.platformRole ? { platformRole: input.platformRole } : {}),
    });

    return this.usersRepository.save(user);
  }

  /** Create an employee account. Sign-up is administrator-only. */
  async createEmployee(dto: CreateUserDto): Promise<User> {
    const passwordHash = await argon2.hash(dto.password, {
      type: argon2.argon2id,
    });

    return this.create({
      email: dto.email,
      fullName: dto.fullName,
      passwordHash,
      platformRole: dto.platformRole,
    });
  }

  /**
   * Every account with the clients they work on. `type` narrows it to staff
   * or to client contacts; left out it returns everybody, as it always has,
   * so nothing that reads the full list changes.
   */
  async findAllEmployees(
    type: UserTypeFilter = 'all',
  ): Promise<EmployeeView[]> {
    const users = await this.usersRepository.find({
      order: {
        createdAt: 'DESC',
      },
    });

    const userIds = users.map((user) => user.id);

    const [memberships, everMemberships] = await Promise.all([
      this.membershipsService.findActiveMembershipsForUsers(userIds),
      this.membershipsService.findAllMembershipsForUsers(userIds),
    ]);

    const typeOf = (user: User): UserType =>
      this.userTypeOf(
        user,
        everMemberships.filter((membership) => membership.userId === user.id),
      );

    return users
      .filter(
        (user) =>
          type === 'all' ||
          (type === 'employees' && typeOf(user) === 'EMPLOYEE') ||
          (type === 'clients' && typeOf(user) === 'CLIENT'),
      )
      .map((user) => ({
        ...this.toEmployeeBase(user),
        userType: typeOf(user),
        clients: memberships
          .filter((membership) => membership.userId === user.id)
          .map((membership) => ({
            membershipId: membership.id,
            companyId: membership.companyId,
            companyName: membership.company?.name ?? '',
            role: membership.role,
            roles: membership.effectiveRoles,
          })),
      }));
  }

  async findOneEmployee(userId: string): Promise<EmployeeView> {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const [memberships, everMemberships] = await Promise.all([
      this.membershipsService.findActiveMembershipsForUsers([user.id]),
      this.membershipsService.findAllMembershipsForUsers([user.id]),
    ]);

    return {
      ...this.toEmployeeBase(user),
      userType: this.userTypeOf(user, everMemberships),
      clients: memberships.map((membership) => ({
        membershipId: membership.id,
        companyId: membership.companyId,
        companyName: membership.company?.name ?? '',
        role: membership.role,
        roles: membership.effectiveRoles,
      })),
    };
  }

  async updateEmployee(
    actor: { id: string; platformRole: PlatformRole },
    userId: string,
    dto: UpdateUserDto,
  ): Promise<EmployeeView> {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // A Super Admin's account is touched by Super Admins only. Otherwise an
    // Agency Admin could reset a Super Admin's password and sign in as them —
    // the one escalation the role split exists to prevent.
    if (
      user.platformRole === PlatformRole.SUPER_ADMIN &&
      actor.platformRole !== PlatformRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException(
        'Only a Super Admin can change a Super Admin account',
      );
    }

    // Nobody switches themselves off: there would be nobody left in the
    // session to switch them back on.
    if (
      actor.id === user.id &&
      dto.status !== undefined &&
      dto.status !== UserStatus.ACTIVE
    ) {
      throw new ForbiddenException('You cannot deactivate your own account');
    }

    // Patched column by column rather than save()d: passwordHash and
    // refreshTokenHash are `select: false`, so a loaded entity does not carry
    // them and saving it whole risks writing them away.
    const patch: Partial<
      Pick<
        User,
        | 'fullName'
        | 'status'
        | 'passwordHash'
        | 'refreshTokenHash'
        | 'sessionsValidFrom'
      >
    > = {};

    if (dto.fullName !== undefined) {
      patch.fullName = dto.fullName.trim();
    }

    // `platformRole` is deliberately not handled here. Role changes go through
    // changePlatformRole() so that the guard rails — no self-demotion, no
    // demoting the last Super Admin, and revoking the stale token — apply on
    // every path rather than only on the dedicated route.

    if (dto.status !== undefined) {
      if (dto.status !== UserStatus.ACTIVE) {
        await this.assertNotLastSuperAdmin(
          user,
          'The last active Super Admin cannot be deactivated',
        );
      }

      patch.status = dto.status;

      // Losing access means the existing session must not survive.
      if (dto.status !== UserStatus.ACTIVE) {
        patch.refreshTokenHash = null;
        patch.sessionsValidFrom = new Date();
      }
    }

    if (dto.password !== undefined) {
      patch.passwordHash = await argon2.hash(dto.password, {
        type: argon2.argon2id,
      });
      patch.refreshTokenHash = null;
      patch.sessionsValidFrom = new Date();
    }

    if (Object.keys(patch).length > 0) {
      await this.usersRepository.update({ id: user.id }, patch);
    }

    return this.findOneEmployee(user.id);
  }

  /**
   * Assign or revoke an administrator role (Super Admin only).
   *
   * Two guard rails: nobody changes their own role, and the platform must keep
   * at least one active Super Admin — otherwise a single mistaken demotion
   * locks everyone out of client deletion and role management for good.
   *
   * The role travels inside the access token, so the refresh token is cleared:
   * the change then takes effect on the target's next refresh rather than
   * whenever their current token happens to expire.
   */
  async changePlatformRole(
    actorId: string,
    userId: string,
    platformRole: PlatformRole,
  ): Promise<EmployeeView> {
    const user = await this.usersRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (actorId === userId) {
      throw new ForbiddenException('You cannot change your own platform role');
    }

    if (user.platformRole === platformRole) {
      return this.findOneEmployee(user.id);
    }

    if (platformRole !== PlatformRole.SUPER_ADMIN) {
      await this.assertNotLastSuperAdmin(
        user,
        'At least one active Super Admin is required',
      );
    }

    await this.usersRepository.update(
      { id: user.id },
      { platformRole, refreshTokenHash: null, sessionsValidFrom: new Date() },
    );

    return this.findOneEmployee(user.id);
  }

  /**
   * Refuse to remove the platform's last way back in.
   *
   * Losing every Super Admin means nobody can assign admins or delete a client
   * again without editing the database by hand, and it can happen two ways —
   * demoting them, or deactivating them — so both go through this check.
   */
  private async assertNotLastSuperAdmin(
    user: User,
    message: string,
  ): Promise<void> {
    if (
      user.platformRole !== PlatformRole.SUPER_ADMIN ||
      user.status !== UserStatus.ACTIVE
    ) {
      return;
    }

    const remainingSuperAdmins = await this.usersRepository.count({
      where: {
        platformRole: PlatformRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
    });

    if (remainingSuperAdmins <= 1) {
      throw new ConflictException(message);
    }
  }

  private userTypeOf(
    user: User,
    memberships: {
      roles: CompanyMembershipRole[];
      role: CompanyMembershipRole;
    }[],
  ): UserType {
    if (user.platformRole !== PlatformRole.USER || memberships.length === 0) {
      return 'EMPLOYEE';
    }

    const roles = memberships.flatMap((membership) =>
      membership.roles?.length ? membership.roles : [membership.role],
    );

    return roles.every((role) => CLIENT_ROLES.includes(role))
      ? 'CLIENT'
      : 'EMPLOYEE';
  }

  private toEmployeeBase(
    user: User,
  ): Omit<EmployeeView, 'clients' | 'userType'> {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      platformRole: user.platformRole,
      status: user.status,
      createdAt: user.createdAt,
    };
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findOne({
      where: {
        email: this.normalizeEmail(email),
      },
    });
  }

  async findByEmailWithPassword(email: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', {
        email: this.normalizeEmail(email),
      })
      .getOne();
  }

  async findActiveById(id: string): Promise<User | null> {
    return this.usersRepository.findOne({
      where: {
        id,
        status: UserStatus.ACTIVE,
      },
    });
  }

  async findActiveByIdWithRefreshTokenHash(id: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .addSelect('user.refreshTokenHash')
      .addSelect('user.sessionsValidFrom')
      .where('user.id = :id', { id })
      .andWhere('user.status = :status', { status: UserStatus.ACTIVE })
      .getOne();
  }

  async updateRefreshTokenHash(
    userId: string,
    refreshTokenHash: string,
  ): Promise<void> {
    await this.usersRepository.update({ id: userId }, { refreshTokenHash });
  }

  /**
   * Sets a new password and signs the account out everywhere — whoever asked
   * for the reset may not be the person holding the old session.
   */
  async replacePassword(userId: string, password: string): Promise<void> {
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    await this.usersRepository.update(
      { id: userId },
      { passwordHash, refreshTokenHash: null, sessionsValidFrom: new Date() },
    );
  }

  async clearRefreshTokenHash(userId: string): Promise<void> {
    await this.usersRepository.update(
      { id: userId },
      { refreshTokenHash: null },
    );
  }
}
