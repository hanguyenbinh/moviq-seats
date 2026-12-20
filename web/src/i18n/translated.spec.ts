import { describe, expect, it } from 'vitest';
import sameInBoth from './same-in-both.json';

/** T130: every `vi` key exists and is really translated (US12); the words that are the same in both languages are listed in same-in-both.json. */
const files = import.meta.glob<{ default: Record<string, unknown> }>('./{en,vi}/*.json', { eager: true });

function flatten(prefix: string, obj: Record<string, unknown>, out: Map<string, string>): void {
  for (const [k, v] of Object.entries(obj)) {
    const key = `${prefix}.${k}`;
    if (v !== null && typeof v === 'object') flatten(key, v as Record<string, unknown>, out);
    else out.set(key, String(v));
  }
}

function catalog(lang: 'en' | 'vi'): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, mod] of Object.entries(files)) {
    const m = path.match(/^\.\/(en|vi)\/(\w+)\.json$/);
    if (m && m[1] === lang) flatten(m[2], mod.default, out);
  }
  return out;
}

describe('vi is translated', () => {
  const en = catalog('en');
  const vi = catalog('vi');
  const allowed = new Set<string>(sameInBoth);

  it('happy: every en key exists in vi, with a non-empty value', () => {
    const missing = [...en.keys()].filter((k) => !vi.get(k)?.trim());
    expect(missing).toEqual([]);
  });

  it('negative: no vi value equals its en value, except the keys of same-in-both.json', () => {
    const same = [...en].filter(([k, v]) => vi.get(k) === v && !allowed.has(k)).map(([k]) => k);
    expect(same).toEqual([]);
  });

  it('validation: same-in-both.json lists only keys that exist and really are the same in both', () => {
    const stale = [...allowed].filter((k) => !en.has(k) || vi.get(k) !== en.get(k));
    expect(stale).toEqual([]);
  });
});
