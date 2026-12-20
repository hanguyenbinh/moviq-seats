import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../../i18n';
import { DataTable, type Column, type DataTableProps } from './DataTable';

interface Row {
  id: string;
  name: string;
  email: string;
}
const ROWS: Row[] = [
  { id: 'r1', name: 'Ann', email: 'ann@example.com' },
  { id: 'r2', name: 'Bob', email: 'bob@example.com' },
];
const COLUMNS: Column<Row>[] = [
  { key: 'name', header: 'Name', sortKey: 'name', render: (r) => r.name },
  { key: 'email', header: 'Email', render: (r) => r.email },
];
const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;

function setup(over: Partial<DataTableProps<Row>> = {}) {
  const props: DataTableProps<Row> = {
    caption: 'Users',
    columns: COLUMNS,
    rows: ROWS,
    rowId: (r) => r.id,
    rowLabel: (r) => r.name,
    state: 'ready',
    ...over,
  };
  return render(<DataTable {...props} />);
}

/** T094: shared admin table (R§13 UI): states, sort, bulk select, pagination. */
describe('DataTable', () => {
  beforeEach(() => setLanguage('en'));

  it('happy: renders the caption, headers and one row per item', () => {
    setup();
    const table = screen.getByRole('table', { name: 'Users' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Email']);
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('bob@example.com')).toBeInTheDocument();
  });

  it('edge: loading shows a status and no table', () => {
    setup({ state: 'loading' });
    expect(screen.getByRole('status')).toHaveTextContent(t('admin.state.loading'));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('negative: error shows an alert and the retry button calls onRetry', () => {
    const onRetry = vi.fn();
    setup({ state: 'error', error: 'Boom', onRetry });
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    fireEvent.click(screen.getByRole('button', { name: t('admin.state.retry') }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('edge: no rows shows the empty text instead of the table', () => {
    setup({ rows: [] });
    expect(screen.getByText(t('admin.state.empty'))).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('happy: a sortable header is a button that calls onSort; others are plain text', () => {
    const onSort = vi.fn();
    setup({ onSort, sort: { field: 'name', dir: 'desc' } });
    const [name, email] = screen.getAllByRole('columnheader');
    expect(name).toHaveAttribute('aria-sort', 'descending');
    expect(email).not.toHaveAttribute('aria-sort');
    expect(within(email).queryByRole('button')).toBeNull();
    fireEvent.click(within(name).getByRole('button', { name: 'Name' }));
    expect(onSort).toHaveBeenCalledWith('name');
  });

  it('edge: ascending sort is announced as ascending', () => {
    setup({ onSort: vi.fn(), sort: { field: 'name', dir: 'asc' } });
    expect(screen.getAllByRole('columnheader')[0]).toHaveAttribute('aria-sort', 'ascending');
  });

  it('happy: row checkboxes (labelled by the row) add and remove ids; the count shows', () => {
    const onSelect = vi.fn();
    setup({ selected: new Set(['r1']), onSelect });
    expect(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Ann' }) })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Bob' }) }));
    expect(onSelect).toHaveBeenLastCalledWith(new Set(['r1', 'r2']));
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Ann' }) }));
    expect(onSelect).toHaveBeenLastCalledWith(new Set());
  });

  it('happy: select-all selects every row of the page; when all are selected it clears them', () => {
    const onSelect = vi.fn();
    const { rerender } = setup({ selected: new Set(), onSelect });
    const all = screen.getByRole('checkbox', { name: t('admin.table.selectAll') });
    expect(all).not.toBeChecked();
    fireEvent.click(all);
    expect(onSelect).toHaveBeenLastCalledWith(new Set(['r1', 'r2']));
    rerender(
      <DataTable
        caption="Users"
        columns={COLUMNS}
        rows={ROWS}
        rowId={(r) => r.id}
        rowLabel={(r) => r.name}
        state="ready"
        selected={new Set(['r1', 'r2'])}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByRole('checkbox', { name: t('admin.table.selectAll') })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    expect(onSelect).toHaveBeenLastCalledWith(new Set());
  });

  it('edge: without onSelect there are no checkboxes', () => {
    setup();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('happy: pagination shows the page and total and moves with the buttons', () => {
    const onPage = vi.fn();
    setup({ paging: { page: 2, pageSize: 20, total: 45, onPage, onPageSize: vi.fn() } });
    const nav = screen.getByRole('navigation', { name: t('admin.table.pagination') });
    expect(nav).toHaveTextContent(t('admin.table.pageInfo', { page: 2, pages: 3, total: 45 }));
    fireEvent.click(within(nav).getByRole('button', { name: t('admin.table.next') }));
    expect(onPage).toHaveBeenLastCalledWith(3);
    fireEvent.click(within(nav).getByRole('button', { name: t('admin.table.prev') }));
    expect(onPage).toHaveBeenLastCalledWith(1);
  });

  it('edge: first page cannot go back, last page cannot go forward', () => {
    const { unmount } = setup({ paging: { page: 1, pageSize: 20, total: 45, onPage: vi.fn(), onPageSize: vi.fn() } });
    expect(screen.getByRole('button', { name: t('admin.table.prev') })).toBeDisabled();
    unmount();
    setup({ paging: { page: 3, pageSize: 20, total: 45, onPage: vi.fn(), onPageSize: vi.fn() } });
    expect(screen.getByRole('button', { name: t('admin.table.next') })).toBeDisabled();
  });

  it('edge: the page count never passes 500 (R§12) and an empty total is one page', () => {
    const { unmount } = setup({ paging: { page: 500, pageSize: 20, total: 100000, onPage: vi.fn(), onPageSize: vi.fn() } });
    expect(screen.getByRole('button', { name: t('admin.table.next') })).toBeDisabled();
    unmount();
    setup({ rows: [], paging: { page: 1, pageSize: 20, total: 0, onPage: vi.fn(), onPageSize: vi.fn() } });
    expect(screen.getByRole('navigation', { name: t('admin.table.pagination') })).toHaveTextContent(
      t('admin.table.pageInfo', { page: 1, pages: 1, total: 0 }),
    );
  });

  it('happy: the page size select offers 20, 50 and 100', () => {
    const onPageSize = vi.fn();
    setup({ paging: { page: 1, pageSize: 20, total: 45, onPage: vi.fn(), onPageSize } });
    const select = screen.getByRole('combobox', { name: t('admin.table.pageSize') });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['20', '50', '100']);
    fireEvent.change(select, { target: { value: '50' } });
    expect(onPageSize).toHaveBeenCalledWith(50);
  });

  it('happy: "load more" appears only while hasMore and calls onLoadMore', () => {
    const onLoadMore = vi.fn();
    const { unmount } = setup({ hasMore: true, onLoadMore });
    fireEvent.click(screen.getByRole('button', { name: t('admin.table.loadMore') }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    unmount();
    setup({ hasMore: false, onLoadMore });
    expect(screen.queryByRole('button', { name: t('admin.table.loadMore') })).toBeNull();
  });
});
