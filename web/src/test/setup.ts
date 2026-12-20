import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// The default 1000 ms wait of `findBy*` / `waitFor` is too tight when the whole suite runs in parallel under coverage:
// the first test of a heavy file (e.g. EventDrawer "happy (US11.3)") once failed at 1101 ms and passed alone.
configure({ asyncUtilTimeout: 4000 });

// Node ≥ 25 defines its own `localStorage` / `sessionStorage` getters (undefined without --localstorage-file); they
// shadow jsdom's. Point both globals at jsdom's storage before anything reads them (i18n reads it at import).
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (jsdomWindow) {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, name, { value: jsdomWindow[name], configurable: true, writable: true });
  }
}

await import('../i18n');
