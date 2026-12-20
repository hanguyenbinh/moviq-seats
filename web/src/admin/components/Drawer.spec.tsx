import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../../i18n';
import { Drawer } from './Drawer';

const t = (k: string) => i18n.t(k) as string;

/** T094: side panel with a focus trap (R§14, FR-047). */
describe('Drawer', () => {
  beforeEach(() => setLanguage('en'));

  it('happy: a modal dialog named by its title with the content inside', () => {
    render(
      <Drawer title="Edit user" onClose={vi.fn()}>
        <input aria-label="Name" />
      </Drawer>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Edit user' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toContainElement(screen.getByLabelText('Name'));
  });

  it('happy: focus starts on the close button; the close button and Escape call onClose', async () => {
    const onClose = vi.fn();
    render(
      <Drawer title="T" onClose={onClose}>
        <input aria-label="Name" />
      </Drawer>,
    );
    const close = screen.getByRole('button', { name: t('admin.drawer.close') });
    expect(close).toHaveFocus();
    fireEvent.click(close);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('edge: Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last', async () => {
    render(
      <Drawer title="T" onClose={vi.fn()}>
        <input aria-label="Name" />
        <button type="button">Save</button>
      </Drawer>,
    );
    const close = screen.getByRole('button', { name: t('admin.drawer.close') });
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(save).toHaveFocus();
  });

  it('edge: a click on the backdrop closes it, a click inside does not', () => {
    const onClose = vi.fn();
    render(
      <Drawer title="T" onClose={onClose}>
        <p>Inside</p>
      </Drawer>,
    );
    fireEvent.click(screen.getByText('Inside'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('drawer-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('edge: focus returns to the opener when the drawer closes', () => {
    function Host({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">Opener</button>
          {open ? (
            <Drawer title="T" onClose={vi.fn()}>
              <p>x</p>
            </Drawer>
          ) : null}
        </>
      );
    }
    const { rerender } = render(<Host open={false} />);
    screen.getByRole('button', { name: 'Opener' }).focus();
    rerender(<Host open />);
    expect(screen.getByRole('button', { name: t('admin.drawer.close') })).toHaveFocus();
    rerender(<Host open={false} />);
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
  });
});
