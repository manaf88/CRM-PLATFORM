import { CompanyAccessGuard } from './company-access.guard';

/** Workspace context (D-1), in both rollout modes. */
describe('CompanyAccessGuard — workspace context', () => {
  const run = async (input: {
    roles: string[];
    header?: string;
    mode?: 'optional' | 'required';
    platformRole?: string;
  }) => {
    if (input.mode) {
      process.env.WORKSPACE_CONTEXT_ENFORCEMENT = input.mode;
    } else {
      delete process.env.WORKSPACE_CONTEXT_ENFORCEMENT;
    }

    const user: Record<string, unknown> = {
      id: 'u-1',
      platformRole: input.platformRole ?? 'USER',
    };
    const headers: Record<string, string> = {};
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          user,
          params: { companyId: 'c-1' },
          header: () => input.header,
        }),
        getResponse: () => ({
          setHeader: (name: string, value: string) => {
            headers[name] = value;
          },
        }),
      }),
    };
    const guard = new CompanyAccessGuard({
      findActiveMembershipRoles: () => Promise.resolve(input.roles),
    } as never);

    const allowed = await guard.canActivate(context as never);

    return { allowed, user, headers };
  };

  afterAll(() => {
    delete process.env.WORKSPACE_CONTEXT_ENFORCEMENT;
  });

  it('settles single-side accounts without a header', async () => {
    expect((await run({ roles: ['DESIGNER'] })).user.workspace).toEqual({
      companyId: 'c-1',
      context: 'AGENCY',
    });
    expect((await run({ roles: ['CLIENT_OWNER'] })).user.workspace).toEqual({
      companyId: 'c-1',
      context: 'CLIENT',
    });
  });

  it('compatibility mode (default): a mixed account without a header works as before', async () => {
    const { allowed, user, headers } = await run({
      roles: ['DESIGNER', 'CLIENT_OWNER'],
    });

    expect(allowed).toBe(true);
    expect(user.workspace).toBeUndefined();
    expect(headers).toEqual({});
  });

  it('compatibility mode still validates and applies a header that is sent', async () => {
    const { user } = await run({
      roles: ['DESIGNER', 'CLIENT_OWNER'],
      header: 'client',
    });

    expect(user.workspace).toEqual({ companyId: 'c-1', context: 'CLIENT' });
    await expect(
      run({ roles: ['DESIGNER'], header: 'CLIENT' }),
    ).rejects.toMatchObject({ response: { code: 'WORKSPACE_NOT_HELD' } });
  });

  it('required mode: a mixed account without a header is refused', async () => {
    await expect(
      run({ roles: ['DESIGNER', 'CLIENT_OWNER'], mode: 'required' }),
    ).rejects.toMatchObject({
      response: { code: 'WORKSPACE_CONTEXT_REQUIRED' },
    });
  });

  it('refuses an unknown value and a company the person is not on', async () => {
    await expect(
      run({ roles: ['DESIGNER'], header: 'boss' }),
    ).rejects.toMatchObject({
      response: { code: 'WORKSPACE_CONTEXT_INVALID' },
    });
    await expect(run({ roles: [] })).rejects.toMatchObject({ status: 403 });
  });

  it('puts platform admins in the agency workspace', async () => {
    const { user } = await run({ roles: [], platformRole: 'SUPER_ADMIN' });

    expect(user.workspace).toEqual({ companyId: 'c-1', context: 'AGENCY' });
  });
});
