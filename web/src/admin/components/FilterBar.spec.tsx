import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../../i18n';
import { FilterBar, type FilterField } from './FilterBar';

const t = (k: string) => i18n.t(k) as string;
const FIELDS: FilterField[] = [
  { name: 'q', label: 'Search', type: 'text' },
  { name: 'role', label: 'Role', type: 'select', options: [{ value: 'USER', label: 'User' }, { value: 'ADMIN', label: 'Admin' }] },
  { name: 'from', label: 'From', type: 'date' },
  { name: 'full', label: 'Full only', type: 'checkbox' },
];
const EMPTY = { q: '', role: '', from: '', full: '' };

/** T094: URL-backed filter form (R§13 UI). */
describe('FilterBar', () => {
  beforeEach(() => setLanguage('en'));

  it('happy: every field is labelled and shows the current value', () => {
    render(<FilterBar fields={FIELDS} values={{ ...EMPTY, q: 'ali', role: 'ADMIN', from: '2027-01-10', full: 'true' }} onApply={vi.fn()} />);
    expect(screen.getByLabelText('Search')).toHaveValue('ali');
    expect(screen.getByLabelText('Role')).toHaveValue('ADMIN');
    expect(screen.getByLabelText('From')).toHaveValue('2027-01-10');
    expect(screen.getByLabelText('Full only')).toBeChecked();
    expect(screen.getByRole('search', { name: t('admin.filters.label') })).toBeInTheDocument();
  });

  it('edge: a select starts with an "any" option that has the empty value', () => {
    render(<FilterBar fields={FIELDS} values={EMPTY} onApply={vi.fn()} />);
    const options = Array.from((screen.getByLabelText('Role') as HTMLSelectElement).options).map((o) => [o.value, o.textContent]);
    expect(options).toEqual([['', t('admin.filters.any')], ['USER', 'User'], ['ADMIN', 'Admin']]);
  });

  it('happy: Apply sends every value (empty ones as empty strings)', async () => {
    const onApply = vi.fn();
    render(<FilterBar fields={FIELDS} values={EMPTY} onApply={onApply} />);
    await userEvent.type(screen.getByLabelText('Search'), 'bob');
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'USER' } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2027-01-10' } });
    fireEvent.click(screen.getByLabelText('Full only'));
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(onApply).toHaveBeenCalledWith({ q: 'bob', role: 'USER', from: '2027-01-10', full: 'true' });
  });

  it('edge: Enter in the search box applies; unchecking a checkbox sends the empty string', async () => {
    const onApply = vi.fn();
    render(<FilterBar fields={FIELDS} values={{ ...EMPTY, full: 'true' }} onApply={onApply} />);
    fireEvent.click(screen.getByLabelText('Full only'));
    await userEvent.type(screen.getByLabelText('Search'), 'x{Enter}');
    expect(onApply).toHaveBeenCalledWith({ ...EMPTY, q: 'x' });
  });

  it('happy: Clear applies all-empty values and empties the inputs', () => {
    const onApply = vi.fn();
    render(<FilterBar fields={FIELDS} values={{ ...EMPTY, q: 'ali' }} onApply={onApply} />);
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.clear') }));
    expect(onApply).toHaveBeenCalledWith(EMPTY);
    expect(screen.getByLabelText('Search')).toHaveValue('');
  });

  it('edge: new values from the URL replace what is typed', () => {
    const { rerender } = render(<FilterBar fields={FIELDS} values={EMPTY} onApply={vi.fn()} />);
    rerender(<FilterBar fields={FIELDS} values={{ ...EMPTY, q: 'from-url' }} onApply={vi.fn()} />);
    expect(screen.getByLabelText('Search')).toHaveValue('from-url');
  });

  it('edge: an id prefix keeps two bars on one page apart', () => {
    render(
      <>
        <FilterBar fields={FIELDS} values={EMPTY} onApply={vi.fn()} idPrefix="a" />
        <FilterBar fields={FIELDS} values={EMPTY} onApply={vi.fn()} idPrefix="b" />
      </>,
    );
    const ids = screen.getAllByLabelText('Search').map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });
});
