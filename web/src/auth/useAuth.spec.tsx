import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAuth } from './AuthProvider';

function Probe() {
  useAuth();
  return null;
}

/** Coverage review 2026-12-19: useAuth outside its provider is a programming error. */
describe('useAuth', () => {
  it('negative: outside AuthProvider → throws a clear error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow('useAuth must be used inside AuthProvider');
    spy.mockRestore();
  });
});
