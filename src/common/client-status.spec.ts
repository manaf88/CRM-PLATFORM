import { assertClientActive } from './client-status';

/** New work only for ACTIVE clients (BE-AC-1). */
describe('assertClientActive', () => {
  const managerWith = (rows: { status: string }[]) =>
    ({ query: () => Promise.resolve(rows) }) as never;

  it('lets new work through for an ACTIVE client', async () => {
    await expect(
      assertClientActive(managerWith([{ status: 'ACTIVE' }]), 'c-1'),
    ).resolves.toBeUndefined();
  });

  it.each(['INACTIVE', 'ARCHIVED'])(
    'refuses new work for an %s client with 409 CLIENT_NOT_ACTIVE',
    async (status) => {
      await expect(
        assertClientActive(managerWith([{ status }]), 'c-1'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'CLIENT_NOT_ACTIVE', clientStatus: status },
      });
    },
  );

  it('answers 404 for a client that does not exist', async () => {
    await expect(
      assertClientActive(managerWith([]), 'c-1'),
    ).rejects.toMatchObject({ status: 404 });
  });
});
