import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { formatDateTime } from '../i18n/format';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { EventListPage } from './EventListPage';

const row = (o: Record<string, unknown> = {}) => ({
  id: '0190a6f0-0000-7000-8000-0000000000e1',
  title: 'Meetup',
  startsAt: '2027-01-10T12:00:00.000Z',
  capacity: 10,
  seatsLeft: 6,
  organizerName: 'Lan',
  ...o,
});

const page = (routes: Record<string, FakeRoute>) => {
  const api = fakeApi(routes);
  renderPage(<EventListPage />, { path: '/', route: '/', fetchFn: api.fetchFn });
  return api;
};

/** T062: upcoming events list (US3; R§14, R§15). */
describe('EventListPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('happy: loading, then one row per event with a link, seats left, organizer and the date', async () => {
    page({ 'GET /api/events': { status: 200, body: { items: [row(), row({ id: 'e2', title: 'Workshop', seatsLeft: 0 })], nextCursor: null } } });
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    const link = await screen.findByRole('link', { name: 'Meetup' });
    expect(link).toHaveAttribute('href', '/events/0190a6f0-0000-7000-8000-0000000000e1');
    expect(screen.getByText('6 seats left')).toBeInTheDocument();
    expect(screen.getByText('0 seats left')).toBeInTheDocument();
    expect(screen.getAllByText('Organized by Lan')).toHaveLength(2);
    expect(screen.getAllByText(formatDateTime('2027-01-10T12:00:00.000Z', 'en'))).toHaveLength(2);
  });

  it('edge: empty → "No upcoming events yet."', async () => {
    page({ 'GET /api/events': { status: 200, body: { items: [], nextCursor: null } } });
    expect(await screen.findByText('No upcoming events yet.')).toBeInTheDocument();
  });

  it('negative: a server error → translated error message', async () => {
    page({ 'GET /api/events': { status: 503, body: { code: 'BUSY_RETRY' } } });
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('errors.BUSY_RETRY'));
  });

  it('happy: "Load more" fetches the next cursor and appends rows', async () => {
    const api = page({
      'GET /api/events': { status: 200, body: { items: [row()], nextCursor: 'c1' } },
      'GET /api/events?cursor=c1': { status: 200, body: { items: [row({ id: 'e2', title: 'Workshop' })], nextCursor: null } },
    });
    await screen.findByRole('link', { name: 'Meetup' });
    screen.getByRole('button', { name: 'Load more' }).click();
    expect(await screen.findByRole('link', { name: 'Workshop' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Meetup' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(api.calls().map((c) => c.key)).toEqual(['GET /api/events', 'GET /api/events?cursor=c1']);
  });

  it('edge: dates and texts in Vietnamese', async () => {
    setLanguage('vi');
    page({ 'GET /api/events': { status: 200, body: { items: [row()], nextCursor: null } } });
    expect(await screen.findByText(formatDateTime('2027-01-10T12:00:00.000Z', 'vi'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('events.page.seatsLeft', { count: 6 }))).toBeInTheDocument();
  });
});
