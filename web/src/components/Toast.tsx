import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export interface ToastInput {
  kind: 'info' | 'success' | 'error';
  message: string;
}

interface ToastItem extends ToastInput {
  id: number;
}

const ToastContext = createContext<{ show(t: ToastInput): void }>({ show: () => undefined });

/** Toast queue; each toast is a `role="status"` region with a close button (T040). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const close = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const api = useMemo(
    () => ({
      show(input: ToastInput) {
        next.current += 1;
        const id = next.current;
        setItems((xs) => [...xs, { ...input, id }]);
      },
    }),
    [],
  );
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts">
        {items.map((x) => (
          <div key={x.id} role="status" className={`toast toast-${x.kind}`}>
            <span>{x.message}</span>
            <button type="button" aria-label={t('common.close')} onClick={() => close(x.id)}>
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): { show(t: ToastInput): void } {
  return useContext(ToastContext);
}
