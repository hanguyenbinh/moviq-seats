import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { EventDrawer } from './EventDrawer';
import { keys, ok, pageOf, qs, renderAdmin } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const detail = {
  id: 'e1', title: 'Standup', startsAt: '2027-03-01T10:00:00.000Z', capacity: 10, confirmedCount: 8, waitlistCount: 3, status: 'SCHEDULED',
  started: false, organizerName: 'Lan', organizerId: 'o1', fillRate: 0.8, version: 7, detailsVersion: 4,
};

/** C3: clearing the start field must not throw in render. */
describe('EventDrawer start field cleared', () => {
  const open = () =>
    renderAdmin(<EventDrawer eventId="e1" onClose={vi.fn()} onChanged={vi.fn()} />, {
      path: '/',
      route: '/',
      routes: {
        'GET /api/admin/events/e1': ok(detail),
        [`GET /api/admin/events/e1/registrations?${qs({ page: '1', pageSize: '20' })}`]: ok(pageOf([])),
        [`GET /api/admin/events/e1/promotions?${qs({ page: '1', pageSize: '20' })}`]: ok(pageOf([])),
      },
    });

  it('negative: clearing the start keeps the drawer, and Save shows a required error without a PATCH', async () => {
    const api = open();
    const start = await screen.findByLabelText(t('admin.events.drawer.startsAt'));
    fireEvent.change(start, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.drawer.save') }));
    expect(await screen.findByText(t('validation.required'))).toBeInTheDocument();
    expect(keys(api).some((k) => k.startsWith('PATCH'))).toBe(false);
  });
});
