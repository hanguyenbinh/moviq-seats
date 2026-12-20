import IntlMessageFormat from 'intl-messageformat';
import { describe, expect, it } from 'vitest';
import { CLIENT_CODES } from '../api/client-codes';
import { ErrorCode } from '../contracts-ts/error-code';
import { ValidationRule } from '../contracts-ts/validation-rule';

/** T022: catalogs of R§15 — `{en,vi}/{common,events,admin,errors,validation}.json`, keys `<file>.<path>`. */
const files = import.meta.glob<{ default: Record<string, unknown> }>('./{en,vi}/*.json', { eager: true });
const NAMESPACES = ['common', 'events', 'admin', 'errors', 'validation'];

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

describe('i18n catalogs', () => {
  const en = catalog('en');
  const vi = catalog('vi');

  it('happy: every namespace file exists in en and vi', () => {
    for (const lang of ['en', 'vi']) for (const ns of NAMESPACES) expect(Object.keys(files)).toContain(`./${lang}/${ns}.json`);
  });

  it('happy: en and vi have the same key set', () => {
    expect([...vi.keys()].sort()).toEqual([...en.keys()].sort());
  });

  it('validation: every message parses as ICU in its language', () => {
    for (const [lang, cat] of [['en', en], ['vi', vi]] as const) {
      for (const [key, msg] of cat) expect(() => new IntlMessageFormat(msg, lang), `${lang}:${key}`).not.toThrow();
    }
  });

  it('negative: every server ErrorCode has an errors.<code> key', () => {
    const missing = Object.values(ErrorCode).filter((c) => !en.has(`errors.${c}`));
    expect(missing).toEqual([]);
  });

  it('negative: every ValidationRule has a validation.<rule> key', () => {
    const missing = Object.values(ValidationRule).filter((r) => !en.has(`validation.${r}`));
    expect(missing).toEqual([]);
  });

  it('edge: client-only codes (UNKNOWN_OUTCOME) have keys too', () => {
    for (const c of CLIENT_CODES) expect(en.has(`errors.${c}`)).toBe(true);
  });
});
