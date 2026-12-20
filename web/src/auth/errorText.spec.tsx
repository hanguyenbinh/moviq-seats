import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { EventPage } from '../events/EventPage';
import i18n, { setLanguage } from '../i18n';
import { fakeApi } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { TOKEN_KEY } from './AuthProvider';
import { formErrorText } from './form';

const t = i18n.t.bind(i18n);

/** C5: nginx 429 bodies carry only `code`; `Retry-After` is a header (contracts/api.md §Errors). */
describe('formErrorText RATE_LIMITED', () => {
  beforeEach(() => setLanguage('en'));

  it('negative: 429 with a code only → readable text (default 1 second), no throw', () => {
    expect(formErrorText(t, new ApiError(429, 'RATE_LIMITED'))).toBe('Too many requests. Try again in 1 second.');
  });

  it('happy: seconds come from the Retry-After header value, or from params when the server sent them', () => {
    expect(formErrorText(t, new ApiError(429, 'RATE_LIMITED', {}, [], undefined, 7))).toBe('Too many requests. Try again in 7 seconds.');
    expect(formErrorText(t, new ApiError(429, 'RATE_LIMITED', { retryAfter: 12 }, [], undefined, 7))).toBe('Too many requests. Try again in 12 seconds.');
  });

  it('edge: vi text', () => {
    setLanguage('vi');
    expect(formErrorText(t, new ApiError(429, 'RATE_LIMITED'))).toBe('Quá nhiều yêu cầu. Thử lại sau 1 giây.');
  });

  it('negative (page): a nginx 429 on the event page sign-up shows the readable text in a toast', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    const ID = 'e1';
    const api = fakeApi({
      'GET /api/me': { status: 200, body: { id: 'u1', name: 'Minh', email: 'm@x.io', role: 'USER', preferredLocale: 'en', mustChangePassword: false } },
      [`GET /api/events/${ID}`]: {
        status: 200,
        body: { id: ID, title: 'M', startsAt: '2027-01-10T12:00:00.000Z', capacity: 1, seatsLeft: 1, confirmedCount: 0, waitlistCount: 0, status: 'SCHEDULED', started: false, organizerName: 'L', version: 1 },
      },
      [`GET /api/events/${ID}/me`]: { status: 200, body: { status: null } },
      [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [], nextCursor: null } },
      [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [], nextCursor: null } },
      [`POST /api/events/${ID}/registrations`]: { status: 429, body: { code: 'RATE_LIMITED' }, headers: { 'Retry-After': '9' } },
    });
    renderPage(<EventPage />, { path: `/events/${ID}`, route: '/events/:id', fetchFn: api.fetchFn });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign up' }));
    expect(await screen.findByText('Too many requests. Try again in 9 seconds.')).toBeInTheDocument();
  });
});
