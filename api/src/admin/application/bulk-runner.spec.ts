import { BulkCommandRunnerPort, BulkRequest } from '../../shared/application/command-runner';
import { BulkRunner } from './bulk-runner';

/** T096: the bulk wrapper hands the outer claim to the CommandRunner (R§5) with the admin as claim owner. */
describe('BulkRunner', () => {
  it('happy: one POST claim per request over (action, ids), owned by the admin; the item function is passed through', async () => {
    const seen: BulkRequest[] = [];
    const port: BulkCommandRunnerPort = {
      runBulk: async (request) => {
        seen.push(request);
        return { status: 200, body: { results: [] }, replayed: false };
      },
    };
    const item = async () => ({ status: 200, stored: {} });
    const res = await new BulkRunner(port).run(
      { actorId: 'a1', key: 'k-1', route: '/admin/users/bulk', action: 'disable', ids: ['u1', 'u2'], requestId: 'req-1' },
      item,
    );
    expect(res).toEqual({ status: 200, body: { results: [] }, replayed: false });
    expect(seen).toEqual([
      { userId: 'a1', key: 'k-1', method: 'POST', route: '/admin/users/bulk', hashInput: null, action: 'disable', ids: ['u1', 'u2'], requestId: 'req-1' },
    ]);
  });

  it('negative: an error of the runner (503, 409 in progress, 422 mismatch) reaches the caller unchanged', async () => {
    const port: BulkCommandRunnerPort = {
      runBulk: async () => {
        throw new Error('boom');
      },
    };
    await expect(new BulkRunner(port).run({ actorId: 'a', key: 'k', route: '/r', action: 'a', ids: ['x'], requestId: 'r' }, async () => ({ status: 200, stored: {} }))).rejects.toThrow('boom');
  });
});
