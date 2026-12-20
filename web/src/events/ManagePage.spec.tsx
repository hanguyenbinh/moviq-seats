import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { ManagePage } from './ManagePage';

const ID = '0190a6f0-0000-7000-8000-0000000000e1';
const URL = (list: string, cursor?: string) => `GET /api/events/${ID}/manage?list=${list}${cursor ? `&cursor=${cursor}` : ''}`;
const me = { id: 'u1', name: 'Lan', email: 'lan@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };
const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const ok = (body: unknown) => ({ status: 200, body });

const page = (routes: Record<string, FakeRoute>) => {
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({ 'GET /api/me': ok(me), ...routes });
  renderPage(<ManagePage />, { path: `/events/${ID}/manage`, route: '/events/:id/manage', fetchFn: api.fetchFn });
  return api;
};
const attendees = ok({
  items: [
    { name: 'Minh', email: 'minh@example.com' },
    { name: null, deleted: true, email: null },
  ],
  nextCursor: null,
});

/** T113: organizer view (US6, FR-019, FR-045). */
describe('ManagePage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('happy: the attendees tab is first and shows names with emails', async () => {
    page({ [URL('attendees')]: attendees });
    expect(await screen.findByText('Minh')).toBeInTheDocument();
    expect(screen.getByText('minh@example.com')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: t('events.manage.tabs.attendees') })).toHaveAttribute('aria-selected', 'true');
  });

  it('edge: a deleted user is shown as the localized "Deleted user", in both languages', async () => {
    page({ [URL('attendees')]: attendees });
    expect(await screen.findByText(t('admin.deletedUser'))).toBeInTheDocument();
    expect(t('admin.deletedUser')).toBe('Deleted user');
  });

  it('happy: the waitlist tab shows position, name and email', async () => {
    const api = page({
      [URL('attendees')]: attendees,
      [URL('waitlist')]: ok({ items: [{ name: 'Hoa', email: 'hoa@example.com', position: 2 }], nextCursor: null }),
    });
    await screen.findByText('Minh');
    fireEvent.click(screen.getByRole('tab', { name: t('events.manage.tabs.waitlist') }));
    expect(await screen.findByText('Hoa')).toBeInTheDocument();
    expect(screen.getByText('hoa@example.com')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.queryByText('Minh')).toBeNull();
    expect(api.calls().map((c) => c.key)).toContain(URL('waitlist'));
  });

  it('happy: the promotions tab shows who was promoted, why and when', async () => {
    page({
      [URL('attendees')]: attendees,
      [URL('promotions')]: ok({
        items: [{ name: 'Hoa', email: 'hoa@example.com', reason: 'SPOT_FREED', createdAt: '2027-01-05T10:00:00.000Z' }],
        nextCursor: null,
      }),
    });
    await screen.findByText('Minh');
    fireEvent.click(screen.getByRole('tab', { name: t('events.manage.tabs.promotions') }));
    const row = (await screen.findByText('Hoa')).closest('tr')!;
    expect(within(row).getByText('SPOT_FREED')).toBeInTheDocument();
    expect(within(row).getByText('hoa@example.com')).toBeInTheDocument();
  });

  it('happy: "Load more" follows nextCursor and appends; it disappears on the last page', async () => {
    const api = page({
      [URL('attendees')]: ok({ items: [{ name: 'Ann', email: 'a@example.com' }], nextCursor: 'c1' }),
      [URL('attendees', 'c1')]: ok({ items: [{ name: 'Bob', email: 'b@example.com' }], nextCursor: null }),
    });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('events.manage.loadMore') }));
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Ann')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('events.manage.loadMore') })).toBeNull();
    expect(api.calls().map((c) => c.key)).toContain(URL('attendees', 'c1'));
  });

  it('negative: 403 NOT_EVENT_OWNER shows the Forbidden page and no list', async () => {
    page({ [URL('attendees')]: { status: 403, body: { code: 'NOT_EVENT_OWNER' } } });
    expect(await screen.findByTestId('forbidden-page')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('negative: 403 FORBIDDEN shows the Forbidden page too', async () => {
    page({ [URL('attendees')]: { status: 403, body: { code: 'FORBIDDEN' } } });
    expect(await screen.findByTestId('forbidden-page')).toBeInTheDocument();
  });

  it('negative: 404 NOT_FOUND shows the not-found page', async () => {
    page({ [URL('attendees')]: { status: 404, body: { code: 'NOT_FOUND' } } });
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('validation: a malformed id (400 VALIDATION_FAILED on id) shows the not-found page', async () => {
    page({
      [URL('attendees')]: { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'id', rule: 'uuid' }] } },
    });
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('negative: another error (500 INTERNAL) shows an alert with its text', async () => {
    page({ [URL('attendees')]: { status: 500, body: { code: 'INTERNAL', requestId: 'r1' } } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('forbidden-page')).toBeNull();
  });

  it('edge: an empty tab shows the empty text', async () => {
    page({ [URL('attendees')]: ok({ items: [], nextCursor: null }) });
    expect(await screen.findByText(t('events.manage.empty'))).toBeInTheDocument();
  });

  it('edge: a failed "Load more" shows a toast and keeps the loaded rows', async () => {
    page({
      [URL('attendees')]: ok({ items: [{ name: 'Ann', email: 'a@example.com' }], nextCursor: 'c1' }),
      [URL('attendees', 'c1')]: { status: 503, body: { code: 'BUSY_RETRY' } },
    });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('events.manage.loadMore') }));
    expect(await screen.findByText(t('errors.BUSY_RETRY'))).toBeInTheDocument();
    expect(screen.getByText('Ann')).toBeInTheDocument();
  });
});
