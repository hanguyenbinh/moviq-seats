import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EventRegistrationsPage } from '../admin/EventRegistrationsPage';
import { ok, pageOf, qs, renderAdmin } from '../admin/test-utils';
import { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { TOKEN_KEY } from '../auth/AuthProvider';
import { ManagePage } from './ManagePage';

const REASONS = ['CANCEL', 'ADMIN_REMOVE', 'USER_DELETED', 'CAPACITY_INCREASE', 'SWEEPER', 'EVENT_CANCELLED'];
const EN = ['A spot was freed by a cancellation', 'An administrator removed someone', 'An account was deleted', 'The capacity was raised', 'Automatic catch-up', 'The event was cancelled'];

/** C8: promotion reasons are localized, not raw enum values. */
describe('promotion reasons', () => {
  it('happy: the organizer page shows a readable reason for every enum value', async () => {
    localStorage.clear();
    setLanguage('en');
    localStorage.setItem(TOKEN_KEY, 'tok');
    const items = REASONS.map((r, i) => ({ name: `P${i}`, email: `p${i}@x.io`, reason: r, createdAt: '2027-01-05T10:00:00.000Z' }));
    const routes: Record<string, FakeRoute> = {
      'GET /api/me': { status: 200, body: { id: 'u', name: 'O', email: 'o@x.io', role: 'USER', preferredLocale: 'en', mustChangePassword: false } },
      'GET /api/events/e1/manage?list=attendees': ok({ items: [], nextCursor: null }),
      'GET /api/events/e1/manage?list=promotions': ok({ items, nextCursor: null }),
    };
    const api = fakeApi(routes);
    renderPage(<ManagePage />, { path: '/events/e1/manage', route: '/events/:id/manage', fetchFn: api.fetchFn });
    fireEvent.click(await screen.findByRole('tab', { name: 'Promotions' }));
    await screen.findByText('P0');
    EN.forEach((text, i) => expect(within(screen.getByText(`P${i}`).closest('tr')!).getByText(text)).toBeInTheDocument());
    REASONS.forEach((r) => expect(screen.queryByText(r)).toBeNull());
  });

  it('happy: the admin promotion history shows a readable reason for every enum value', async () => {
    renderAdmin(<EventRegistrationsPage eventId="e1" />, {
      path: '/',
      route: '/',
      routes: {
        [`GET /api/admin/events/e1/registrations?${qs({ page: '1', pageSize: '20' })}`]: ok(pageOf([])),
        [`GET /api/admin/events/e1/promotions?${qs({ page: '1', pageSize: '20' })}`]: ok(
          pageOf(REASONS.map((r, i) => ({ registrationId: `g${i}`, name: `P${i}`, reason: r, createdAt: '2027-01-07T10:00:00.000Z' }))),
        ),
      },
    });
    await screen.findByText('P0');
    EN.forEach((text, i) => expect(within(screen.getByText(`P${i}`).closest('tr')!).getByText(text)).toBeInTheDocument());
  });
});
