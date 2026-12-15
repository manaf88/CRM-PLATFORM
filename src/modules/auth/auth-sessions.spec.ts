import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';

import { UserStatus } from '../users/enums/user-status.enum';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { AuthSession } from './entities/auth-session.entity';

/**
 * One session per device (BE-06): a second device or a second tab no longer
 * signs anybody out, and a copied token still ends its own session.
 */
describe('AuthService — sessions', () => {
  const PASSWORD = 'correct-horse-battery';

  const build = async (
    options: { legacyHash?: string | null; sessionsValidFrom?: Date } = {},
  ) => {
    const passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    const user = {
      id: 'user-1',
      email: 'yasin@example.com',
      fullName: 'Yasin',
      platformRole: PlatformRole.USER,
      status: UserStatus.ACTIVE,
      passwordHash,
      refreshTokenHash: options.legacyHash ?? null,
      sessionsValidFrom: options.sessionsValidFrom ?? null,
    };

    const sessions: AuthSession[] = [];

    const repository = {
      insert: (row: Partial<AuthSession>) => {
        sessions.push({
          previousTokenHash: null,
          rotatedAt: null,
          graceToken: null,
          revokedAt: null,
          revokedReason: null,
          createdAt: new Date(),
          ...row,
        } as AuthSession);

        return Promise.resolve();
      },
      findOne: ({ where }: { where: { id: string; userId: string } }) =>
        Promise.resolve(
          sessions.find(
            (s) => s.id === where.id && s.userId === where.userId,
          ) ?? null,
        ),
      save: (row: AuthSession) => Promise.resolve(row),
      update: (
        where: { id: string; userId: string },
        patch: Partial<AuthSession>,
      ) => {
        const session = sessions.find(
          (s) => s.id === where.id && s.userId === where.userId && !s.revokedAt,
        );

        if (session) Object.assign(session, patch);

        return Promise.resolve();
      },
      delete: () => Promise.resolve(),
    };

    const usersService = {
      findByEmailWithPassword: () => Promise.resolve(user),
      findActiveByIdWithRefreshTokenHash: () => Promise.resolve(user),
      clearRefreshTokenHash: () => {
        user.refreshTokenHash = null;

        return Promise.resolve();
      },
    };

    const config = {
      getOrThrow: (key: string) =>
        ({
          'auth.jwtAccessSecret': 'access-secret-0123456789abcdefghijklmnop',
          'auth.jwtRefreshSecret': 'refresh-secret-0123456789abcdefghijklmno',
          'auth.jwtAccessExpiresIn': '15m',
          'auth.jwtRefreshExpiresIn': '30d',
        })[key],
    };

    const jwt = new JwtService({});
    const service = new AuthService(
      usersService as unknown as UsersService,
      jwt,
      config as never,
      repository as never,
      {
        transaction: (work: (manager: unknown) => Promise<unknown>) =>
          work({ getRepository: () => repository }),
      } as never,
    );

    const signIn = () =>
      service.login({ email: user.email, password: PASSWORD });

    return { service, sessions, user, jwt, signIn };
  };

  it('opens a session per sign-in, so a second device keeps the first signed in', async () => {
    const { service, sessions, signIn } = await build();

    const laptop = await signIn();
    const phone = await signIn();

    expect(sessions).toHaveLength(2);
    await expect(service.refresh(laptop.refreshToken)).resolves.toBeDefined();
    await expect(service.refresh(phone.refreshToken)).resolves.toBeDefined();
  });

  it('rotates the refresh token on every use', async () => {
    const { service, signIn } = await build();

    const first = await signIn();
    const second = await service.refresh(first.refreshToken);

    expect(second.refreshToken).not.toBe(first.refreshToken);
    await expect(service.refresh(second.refreshToken)).resolves.toBeDefined();
  });

  // Staging finding 1: the replaced token used to be accepted for 30 s and
  // answered with the session's current token.
  it('refuses a replaced token immediately and ends the session', async () => {
    const { service, sessions, signIn } = await build();

    const start = await signIn();
    const next = await service.refresh(start.refreshToken);

    await expect(service.refresh(start.refreshToken)).rejects.toMatchObject({
      message: 'Invalid refresh token',
    });
    expect(sessions[0].revokedReason).toBe('REUSE_DETECTED');
    // The token the replay would have been exchanged for is dead too.
    await expect(service.refresh(next.refreshToken)).rejects.toBeDefined();
  });

  it('never stores the current token in a recoverable form', async () => {
    const { service, sessions, signIn } = await build();

    const start = await signIn();
    const next = await service.refresh(start.refreshToken);

    expect(sessions[0].graceToken).toBeNull();
    expect(JSON.stringify(sessions[0])).not.toContain(next.refreshToken);
  });

  it('refuses any older generation of the session, not only the last one', async () => {
    const { service, sessions, signIn } = await build();

    const first = await signIn();
    const second = await service.refresh(first.refreshToken);
    const third = await service.refresh(second.refreshToken);

    await expect(service.refresh(first.refreshToken)).rejects.toBeDefined();
    expect(sessions[0].revokedReason).toBe('REUSE_DETECTED');
    await expect(service.refresh(third.refreshToken)).rejects.toBeDefined();
  });

  it('ends only the session the copied token belongs to', async () => {
    const { service, signIn } = await build();

    const laptop = await signIn();
    const phone = await signIn();
    await service.refresh(laptop.refreshToken);

    await expect(service.refresh(laptop.refreshToken)).rejects.toBeDefined();
    await expect(service.refresh(phone.refreshToken)).resolves.toBeDefined();
  });

  // Staging finding 2: access tokens now name their session.
  it('puts the session id into the access token', async () => {
    const { jwt, sessions, signIn } = await build();

    const { accessToken } = await signIn();

    expect(jwt.decode<{ sid?: string }>(accessToken).sid).toBe(sessions[0].id);
  });

  // Staging finding 3: the cookie must not outlive the token.
  it('reports when the refresh token expires', async () => {
    const { jwt, signIn } = await build();

    const result = await signIn();
    const exp = jwt.decode<{ exp: number }>(result.refreshToken).exp;

    expect(result.refreshTokenExpiresAt.getTime()).toBe(exp * 1000);
  });

  it('signs out only the device that logs out', async () => {
    const { service, signIn } = await build();

    const laptop = await signIn();
    const phone = await signIn();

    await service.logout({
      refreshToken: laptop.refreshToken,
      accessToken: laptop.accessToken,
    });

    await expect(service.refresh(laptop.refreshToken)).rejects.toBeDefined();
    await expect(service.refresh(phone.refreshToken)).resolves.toBeDefined();
  });

  // Staging finding 4: logout with the refresh cookie alone did nothing.
  it('signs out with the refresh cookie alone', async () => {
    const { service, sessions, signIn } = await build();

    const laptop = await signIn();

    await service.logout({ refreshToken: laptop.refreshToken });

    expect(sessions[0].revokedReason).toBe('LOGOUT');
    await expect(service.refresh(laptop.refreshToken)).rejects.toBeDefined();
  });

  it('signs out with the access token alone', async () => {
    const { service, sessions, signIn } = await build();

    const laptop = await signIn();

    await service.logout({ accessToken: laptop.accessToken });

    expect(sessions[0].revokedReason).toBe('LOGOUT');
  });

  it('ignores forged or foreign tokens at logout', async () => {
    const { service, sessions, jwt, signIn } = await build();

    const laptop = await signIn();
    const forged = await jwt.signAsync(
      { sub: 'user-1', sid: sessions[0].id },
      { secret: 'not-the-refresh-secret-at-all-0123456789' },
    );

    await service.logout({ refreshToken: forged, accessToken: 'garbage' });
    // An access token is not accepted as a refresh token, nor the reverse.
    await service.logout({ refreshToken: laptop.accessToken });

    expect(sessions[0].revokedAt).toBeNull();
    await expect(service.refresh(laptop.refreshToken)).resolves.toBeDefined();
  });

  it('ends every session started before a password or role change', async () => {
    const { service, user, signIn } = await build();

    const laptop = await signIn();
    user.sessionsValidFrom = new Date(Date.now() + 1000);

    await expect(service.refresh(laptop.refreshToken)).rejects.toBeDefined();
  });

  it('moves a token from before sessions onto a session, once', async () => {
    const { service, sessions, jwt, user } = await build();

    const legacy = await jwt.signAsync(
      { sub: user.id, email: user.email, platformRole: user.platformRole },
      { secret: 'refresh-secret-0123456789abcdefghijklmno', expiresIn: '30d' },
    );
    user.refreshTokenHash = await argon2.hash(legacy, {
      type: argon2.argon2id,
    });

    const moved = await service.refresh(legacy);

    expect(sessions).toHaveLength(1);
    await expect(service.refresh(moved.refreshToken)).resolves.toBeDefined();
    // The old token cannot be used a second time.
    await expect(service.refresh(legacy)).rejects.toBeDefined();
  });
});
