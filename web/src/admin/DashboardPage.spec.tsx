import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { DashboardPage } from './DashboardPage';
import { fail, keys, ok, renderAdmin, where } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const URL_ = `GET /api/admin/dashboard?${new URLSearchParams({ tz: TZ })}`;
const DATA = {
  users: { total: 12, active: 9, disabled: 3 },
  events: { upcoming: 5, past: 7, cancelled: 2, full: 1, withWaitlist: 4 },
  registrations: { confirmed: 30, waitlisted: 8 },
  signupsToday: 6,
  closestToFull: [
    { id: 'e1', title: 'Morning Standup', fillRate: 1 },
    { id: 'e2', title: 'Board Games', fillRate: 0.5 },
  ],
  outboxPending: 2,
  outboxDead: 1,
};
const stat = (label: string) => screen.getByText(label).parentElement?.textContent;

/** T094: dashboard (US11 11a, FR-029; contracts §Admin dashboard). */
describe('DashboardPage', () => {
  it('happy: asks for the dashboard in the browser time zone and shows every number', async () => {
    const api = renderAdmin(<DashboardPage />, { path: '/admin', route: '/admin', routes: { [URL_]: ok(DATA) } });
    expect(await screen.findByRole('heading', { name: t('admin.dashboard.title') })).toBeInTheDocument();
    await screen.findByText(t('admin.dashboard.totalUsers'));
    expect(keys(api)).toContain(URL_);
    expect(stat(t('admin.dashboard.totalUsers'))).toContain('12');
    expect(stat(t('admin.dashboard.activeUsers'))).toContain('9');
    expect(stat(t('admin.dashboard.disabledUsers'))).toContain('3');
    expect(stat(t('admin.dashboard.upcomingEvents'))).toContain('5');
    expect(stat(t('admin.dashboard.pastEvents'))).toContain('7');
    expect(stat(t('admin.dashboard.cancelledEvents'))).toContain('2');
    expect(stat(t('admin.dashboard.fullEvents'))).toContain('1');
    expect(stat(t('admin.dashboard.waitlistEvents'))).toContain('4');
    expect(stat(t('admin.dashboard.confirmedSpots'))).toContain('30');
    expect(stat(t('admin.dashboard.waitlistedSpots'))).toContain('8');
    expect(stat(t('admin.dashboard.signupsToday'))).toContain('6');
    expect(stat(t('admin.dashboard.pending'))).toContain('2');
    expect(stat(t('admin.dashboard.failed'))).toContain('1');
  });

  it('happy: the events closest to full link to their detail and show the fill rate', async () => {
    renderAdmin(<DashboardPage />, { path: '/admin', route: '/admin', routes: { [URL_]: ok(DATA) } });
    const list = await screen.findByRole('list', { name: t('admin.dashboard.closestToFull') });
    const links = within(list).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['Morning Standup', 'Board Games']);
    expect(links[0]).toHaveAttribute('href', '/admin/events/e1');
    expect(list).toHaveTextContent(t('admin.dashboard.fillRate', { rate: 0.5 }));
  });

  it('edge: no events close to full shows the empty text', async () => {
    renderAdmin(<DashboardPage />, { path: '/admin', route: '/admin', routes: { [URL_]: ok({ ...DATA, closestToFull: [] }) } });
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
  });

  it('happy: failed background messages link to the messages page', async () => {
    renderAdmin(<DashboardPage />, { path: '/admin', route: '/admin', routes: { [URL_]: ok(DATA) } });
    fireEvent.click(await screen.findByRole('link', { name: t('admin.dashboard.viewMessages') }));
    expect(where()).toBe('/admin/messages');
  });

  it('edge: loading shows a status', async () => {
    renderAdmin(<DashboardPage />, { path: '/admin', route: '/admin', routes: { [URL_]: ok(DATA) } });
    expect(await screen.findByRole('status')).toHaveTextContent(t('admin.state.loading'));
  });

  it('negative: a failed load shows the error and "try again" loads it again', async () => {
    let n = 0;
    const api = renderAdmin(<DashboardPage />, {
      path: '/admin',
      route: '/admin',
      routes: { [URL_]: () => (++n === 1 ? { status: 500, body: { code: 'INTERNAL', requestId: 'r-1' } } : { status: 200, body: DATA }) },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.INTERNAL'));
    fireEvent.click(screen.getByRole('button', { name: t('admin.state.retry') }));
    expect(await screen.findByText(t('admin.dashboard.totalUsers'))).toBeInTheDocument();
    expect(keys(api).filter((k) => k === URL_)).toHaveLength(2);
  });

  it('negative: 403 shows its message, not a crash', async () => {
    renderAdmin(<DashboardPage />, { path: '/admin', route: '/admin', routes: { [URL_]: fail(403, 'FORBIDDEN') } });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.FORBIDDEN'));
  });
});
