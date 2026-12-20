import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ToastProvider, useToast } from './Toast';

function Trigger() {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast.show({ kind: 'error', message: 'Something went wrong' })}>
      fire
    </button>
  );
}

/** T023: toasts (R§13 UI). */
describe('Toast', () => {
  it('happy: show() renders a status message that can be closed', async () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByText('fire'));
    expect(screen.getByRole('status').textContent).toContain('Something went wrong');
    await userEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('edge: two toasts stack', async () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    await act(async () => {
      await userEvent.click(screen.getByText('fire'));
      await userEvent.click(screen.getByText('fire'));
    });
    expect(screen.getAllByRole('status')).toHaveLength(2);
  });
});
