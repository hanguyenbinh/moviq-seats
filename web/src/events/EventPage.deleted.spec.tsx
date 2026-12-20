import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../i18n';
import { fakeApi } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { EventPage } from './EventPage';

const ID = '0190a6f0-0000-7000-8000-0000000000e1';

/** Review finding A3: a deleted user comes as `name: null, deleted: true` and shows the localized label. */
describe('EventPage: deleted users', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('attendee and waitlist rows with a null name show "Deleted user"', async () => {
    const api = fakeApi({
      [`GET /api/events/${ID}`]: {
        status: 200,
        body: {
          id: ID, title: 'Meetup', startsAt: '2027-01-10T12:00:00.000Z', capacity: 10, seatsLeft: 6, confirmedCount: 4,
          waitlistCount: 1, status: 'SCHEDULED', started: false, organizerName: 'Lan', version: 3,
        },
      },
      [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [{ name: 'Ann' }, { name: null, deleted: true }], nextCursor: null } },
      [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [{ name: null, deleted: true, position: 1 }], nextCursor: null } },
    });
    renderPage(<EventPage />, { path: `/events/${ID}`, route: '/events/:id', fetchFn: api.fetchFn });
    expect(await screen.findByText('Ann')).toBeInTheDocument();
    expect(screen.getAllByText('Deleted user')).toHaveLength(2);
  });
});
