import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { EventDrawer } from '../admin/EventDrawer';
import { keys, renderAdmin } from '../admin/test-utils';
import { EventPage } from '../events/EventPage';
import { ManagePage } from '../events/ManagePage';
import { setLanguage } from '../i18n';
import { fakeApi } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { vi } from 'vitest';

/** C10: an id from the URL is one path segment (a `/` or `?` in it cannot change the route). */
describe('ids in request paths are encoded', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('negative: the event page asks /api/events/a%2Fb… for the id "a/b"', async () => {
    const api = fakeApi({});
    renderPage(<EventPage />, { path: '/events/a%2Fb', route: '/events/:id', fetchFn: api.fetchFn });
    await screen.findByTestId('not-found-page');
    const calls = api.calls().map((c) => c.key);
    expect(calls).toContain('GET /api/events/a%2Fb');
    expect(calls.filter((k) => k.includes('/a/b'))).toEqual([]);
  });

  it('negative: the manage page asks /api/events/a%2Fb/manage…', async () => {
    const api = fakeApi({});
    renderPage(<ManagePage />, { path: '/events/a%2Fb/manage', route: '/events/:id/manage', fetchFn: api.fetchFn });
    await screen.findByTestId('not-found-page');
    const calls = api.calls().map((c) => c.key);
    expect(calls).toContain('GET /api/events/a%2Fb/manage?list=attendees');
    expect(calls.filter((k) => k.includes('/a/b'))).toEqual([]);
  });

  it('negative: the admin event drawer asks /api/admin/events/a%2Fb', async () => {
    const api = renderAdmin(<EventDrawer eventId="a/b" onClose={vi.fn()} onChanged={vi.fn()} />, { path: '/', route: '/', routes: {} });
    await screen.findByTestId('not-found-page');
    expect(keys(api)).toContain('GET /api/admin/events/a%2Fb');
  });
});
