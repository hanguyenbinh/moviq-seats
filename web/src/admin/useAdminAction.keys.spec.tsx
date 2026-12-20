import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthProvider';
import { ToastProvider } from '../components/Toast';
import { fakeApi, type FakeReply } from '../test/fake-api';
import { useAdminAction } from './useAdmin';

/** C11: an Idempotency-Key lives only until its intent finishes; any success clears the kept ones. */
describe('useAdminAction keys', () => {
  afterEach(() => vi.useRealTimers());

  function setup(x: () => FakeReply) {
    const api = fakeApi({ 'POST /api/x': x, 'POST /api/y': { status: 200, body: {} } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ToastProvider>
        <AuthProvider fetchFn={api.fetchFn}>{children}</AuthProvider>
      </ToastProvider>
    );
    const { result } = renderHook(() => useAdminAction(), { wrapper });
    const xKeys = () => api.calls().flatMap((c, i) => (c.key === 'POST /api/x' ? [api.headersOf(i).get('Idempotency-Key')] : []));
    return { result, xKeys };
  }

  async function runFailing(result: ReturnType<typeof setup>['result']) {
    vi.useFakeTimers();
    const p = result.current.run('POST', '/api/x', { body: { a: 1 } }).catch((e: unknown) => e);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    const err = (await p) as { code: string };
    vi.useRealTimers();
    return err;
  }

  it('happy: after an exhausted BUSY_RETRY the same intent keeps its key for the next try', async () => {
    const { result, xKeys } = setup(() => ({ status: 503, body: { code: 'BUSY_RETRY' } }));
    expect((await runFailing(result)).code).toBe('BUSY_RETRY');
    expect((await runFailing(result)).code).toBe('BUSY_RETRY');
    expect(new Set(xKeys()).size).toBe(1);
  });

  it('negative: after another action succeeds, the same intent gets a new key (no stale replay)', async () => {
    let busy = true;
    const { result, xKeys } = setup(() => (busy ? { status: 503, body: { code: 'BUSY_RETRY' } } : { status: 200, body: {} }));
    await runFailing(result);
    await act(async () => void (await result.current.run('POST', '/api/y')));
    busy = false;
    await act(async () => void (await result.current.run('POST', '/api/x', { body: { a: 1 } })));
    const keys = xKeys();
    expect(keys.length).toBeGreaterThan(1);
    expect(keys[keys.length - 1]).not.toBe(keys[0]);
  });
});
