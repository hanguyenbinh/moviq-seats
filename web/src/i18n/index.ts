import i18n from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';

/** Catalogs of R§15: `{en,vi}/{common,events,admin,errors,validation,notifications}.json`, bundled (`notifications` holds the server's `message_key` texts) (no network load). */
const files = import.meta.glob<{ default: Record<string, unknown> }>('./{en,vi}/*.json', { eager: true });

export const LANGUAGES = ['en', 'vi'] as const;
export type Language = (typeof LANGUAGES)[number];
const STORAGE_KEY = 'seats.lang';

function resources(): Record<string, Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const [path, mod] of Object.entries(files)) {
    const m = /^\.\/(en|vi)\/(\w+)\.json$/.exec(path);
    if (m) (out[m[1]] ??= {})[m[2]] = mod.default;
  }
  return out;
}

const isLanguage = (v: unknown): v is Language => v === 'en' || v === 'vi';

/** Order of R§15: a non-null account value → localStorage → the first browser language starting with `vi` → `en`. */
export function resolveLanguage(o: { account?: string | null; stored?: string | null; browser?: readonly string[] }): Language {
  if (isLanguage(o.account)) return o.account;
  if (isLanguage(o.stored)) return o.stored;
  return o.browser?.some((l) => /^vi(-|$)/i.test(l)) ? 'vi' : 'en';
}

function initialLanguage(): Language {
  const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
  return resolveLanguage({ stored, browser: typeof navigator === 'undefined' ? [] : navigator.languages });
}

void i18n
  .use(ICU)
  .use(initReactI18next)
  .init({
    resources: resources(),
    lng: initialLanguage(),
    fallbackLng: 'en',
    ns: ['common', 'events', 'admin', 'errors', 'validation', 'notifications'],
    defaultNS: 'common',
    nsSeparator: '.',
    keySeparator: '.',
    interpolation: { escapeValue: false },
    initAsync: false,
  });

/** BCP-47 `lang` of the page follows the UI language from the first paint. */
if (typeof document !== 'undefined') document.documentElement.lang = i18n.language;

/** Switches the UI language and remembers it on this device. */
export function setLanguage(lang: Language): void {
  if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, lang);
  void i18n.changeLanguage(lang);
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

export default i18n;
