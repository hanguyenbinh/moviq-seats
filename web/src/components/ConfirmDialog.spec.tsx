import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

const props = (o: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => ({
  open: true,
  title: 'Cancel 3 events?',
  message: 'This cannot be undone.',
  confirmLabel: 'Confirm',
  cancelLabel: 'Back',
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
  ...o,
});

/** T023: ConfirmDialog — names the target, traps focus, Escape cancels (R§13, R§14). */
describe('ConfirmDialog', () => {
  it('happy: shows title and message in a dialog; Confirm calls onConfirm', async () => {
    const p = props();
    render(<ConfirmDialog {...p} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Cancel 3 events?');
    expect(dialog.textContent).toContain('This cannot be undone.');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(p.onConfirm).toHaveBeenCalledTimes(1);
  });

  it('negative: closed → nothing rendered', () => {
    render(<ConfirmDialog {...props({ open: false })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('edge: Escape calls onCancel', async () => {
    const p = props();
    render(<ConfirmDialog {...p} />);
    await userEvent.keyboard('{Escape}');
    expect(p.onCancel).toHaveBeenCalledTimes(1);
  });

  it('edge: focus starts inside and Tab cycles within the dialog', async () => {
    render(
      <>
        <button type="button">outside</button>
        <ConfirmDialog {...props()} />
      </>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 4; i++) {
      await userEvent.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await userEvent.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});
