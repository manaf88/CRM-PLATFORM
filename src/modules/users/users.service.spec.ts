import { ConflictException, ForbiddenException } from '@nestjs/common';
import * as argon2 from 'argon2';

import { AuthService } from '../auth/auth.service';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { MembershipsService } from '../memberships/memberships.service';
import { User } from './entities/user.entity';
import { PlatformRole } from './enums/platform-role.enum';
import { UserStatus } from './enums/user-status.enum';
import { UsersService } from './users.service';

/**
 * The account rules the frontend relies on but must not be the only thing
 * enforcing: who may switch whom off, who may sign in, and who counts as
 * staff.
 */
describe('Account rules', () => {
  const account = (
    id: string,
    platformRole = PlatformRole.USER,
    status = UserStatus.ACTIVE,
  ): User =>
    ({
      id,
      email: `${id}@example.com`,
      fullName: id,
      platformRole,
      status,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }) as User;

  const build = (
    users: User[],
    memberships: { userId: string; roles: CompanyMembershipRole[] }[] = [],
  ) => {
    const updates: { id: string; patch: Partial<User> }[] = [];

    const repository = {
      findOne: ({ where }: { where: { id: string } }) =>
        Promise.resolve(users.find((user) => user.id === where.id) ?? null),
      find: () => Promise.resolve(users),
      count: ({ where }: { where: Partial<User> }) =>
        Promise.resolve(
          users.filter(
            (user) =>
              user.platformRole === where.platformRole &&
              user.status === where.status,
          ).length,
        ),
      update: ({ id }: { id: string }, patch: Partial<User>) => {
        updates.push({ id, patch });

        return Promise.resolve({ affected: 1 });
      },
    };

    const rows = memberships.map((membership, index) => ({
      id: `m-${index}`,
      companyId: 'company-1',
      company: { name: 'Taxero' },
      role: membership.roles[0],
      effectiveRoles: membership.roles,
      ...membership,
    }));

    const membershipsService = {
      findActiveMembershipsForUsers: () => Promise.resolve(rows),
      findAllMembershipsForUsers: () => Promise.resolve(rows),
    };

    return {
      service: new UsersService(
        repository as never,
        membershipsService as unknown as MembershipsService,
      ),
      updates,
    };
  };

  const SUPER = account('super', PlatformRole.SUPER_ADMIN);
  const SUPER_2 = account('super-2', PlatformRole.SUPER_ADMIN);
  const AGENCY = account('agency', PlatformRole.AGENCY_ADMIN);
  const YASIN = account('yasin');

  describe('deactivating employees', () => {
    it('lets an admin deactivate an employee, and ends their session', async () => {
      const { service, updates } = build([AGENCY, YASIN]);

      await service.updateEmployee(AGENCY, 'yasin', {
        status: UserStatus.INACTIVE,
      });

      expect(updates[0].patch).toMatchObject({
        status: UserStatus.INACTIVE,
        refreshTokenHash: null,
      });
    });

    it('refuses to let anybody deactivate themselves', async () => {
      const { service } = build([AGENCY, SUPER]);

      await expect(
        service.updateEmployee(AGENCY, 'agency', {
          status: UserStatus.INACTIVE,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('stops an Agency Admin deactivating a Super Admin', async () => {
      const { service } = build([AGENCY, SUPER, SUPER_2]);

      await expect(
        service.updateEmployee(AGENCY, 'super', {
          status: UserStatus.INACTIVE,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('stops an Agency Admin resetting a Super Admin password', async () => {
      const { service } = build([AGENCY, SUPER]);

      await expect(
        service.updateEmployee(AGENCY, 'super', {
          password: 'a-takeover-password',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('keeps the last active Super Admin', async () => {
      const { service } = build([SUPER, SUPER_2]);

      // SUPER deactivates SUPER_2, leaving one: allowed.
      await service.updateEmployee(SUPER, 'super-2', {
        status: UserStatus.INACTIVE,
      });

      const lastOne = build([
        SUPER,
        account('other-super', PlatformRole.SUPER_ADMIN, UserStatus.INACTIVE),
      ]);

      await expect(
        lastOne.service.updateEmployee(
          account('third-super', PlatformRole.SUPER_ADMIN),
          'super',
          { status: UserStatus.INACTIVE },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('reactivating needs nothing else: the person signs in again', async () => {
      const { service, updates } = build([
        AGENCY,
        account('yasin', PlatformRole.USER, UserStatus.INACTIVE),
      ]);

      await service.updateEmployee(AGENCY, 'yasin', {
        status: UserStatus.ACTIVE,
      });

      expect(updates[0].patch).toEqual({ status: UserStatus.ACTIVE });
    });
  });

  describe('employees and client contacts', () => {
    const CLIENT = account('client');
    const NEW_HIRE = account('new-hire');
    const BOTH = account('both');

    const people = () =>
      build(
        [AGENCY, YASIN, CLIENT, NEW_HIRE, BOTH],
        [
          { userId: 'yasin', roles: [CompanyMembershipRole.DESIGNER] },
          { userId: 'client', roles: [CompanyMembershipRole.CLIENT_OWNER] },
          {
            userId: 'both',
            roles: [
              CompanyMembershipRole.CLIENT_REVIEWER,
              CompanyMembershipRole.ACCOUNT_MANAGER,
            ],
          },
        ],
      );

    it('marks everybody, and keeps returning everybody by default', async () => {
      const { service } = people();

      const all = await service.findAllEmployees();

      expect(
        Object.fromEntries(all.map((user) => [user.id, user.userType])),
      ).toEqual({
        agency: 'EMPLOYEE',
        yasin: 'EMPLOYEE',
        client: 'CLIENT',
        'new-hire': 'EMPLOYEE',
        both: 'EMPLOYEE',
      });
    });

    it('lists staff only for the Employees page', async () => {
      const { service } = people();

      const staff = await service.findAllEmployees('employees');

      expect(staff.map((user) => user.id)).not.toContain('client');
      expect(staff).toHaveLength(4);
    });

    it('lists client contacts only', async () => {
      const { service } = people();

      const clients = await service.findAllEmployees('clients');

      expect(clients.map((user) => user.id)).toEqual(['client']);
    });
  });

  describe('signing in', () => {
    const authFor = async (status: UserStatus) => {
      const passwordHash = await argon2.hash('correct-horse-battery', {
        type: argon2.argon2id,
      });

      const usersService = {
        findByEmailWithPassword: () =>
          Promise.resolve({ ...account('yasin'), status, passwordHash }),
        updateRefreshTokenHash: () => Promise.resolve(),
      };

      return new AuthService(
        usersService as unknown as UsersService,
        { signAsync: () => Promise.resolve('token') } as never,
        { getOrThrow: () => 'secret', get: () => '15m' } as never,
        { insert: () => Promise.resolve() } as never,
        {} as never,
      );
    };

    it('gives a disabled account no tokens', async () => {
      const auth = await authFor(UserStatus.INACTIVE);

      await expect(
        auth.login({
          email: 'yasin@example.com',
          password: 'correct-horse-battery',
        }),
      ).rejects.toMatchObject({ response: { code: 'ACCOUNT_DISABLED' } });
    });

    it('treats a suspended account the same', async () => {
      const auth = await authFor(UserStatus.SUSPENDED);

      await expect(
        auth.login({
          email: 'yasin@example.com',
          password: 'correct-horse-battery',
        }),
      ).rejects.toMatchObject({ response: { code: 'ACCOUNT_DISABLED' } });
    });

    it('says nothing about the account to a wrong password', async () => {
      const auth = await authFor(UserStatus.INACTIVE);

      await expect(
        auth.login({ email: 'yasin@example.com', password: 'wrong-password' }),
      ).rejects.toMatchObject({ message: 'Invalid credentials' });
    });
  });
});
