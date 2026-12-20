import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from '../auth/AuthProvider';
import { ToastProvider } from '../components/Toast';

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

/** Renders `element` at `path` inside ToastProvider + AuthProvider (as main.tsx); other paths show `where` (the current location). */
export function renderPage(element: ReactElement, o: { path: string; route: string; fetchFn: typeof fetch }) {
  return render(
    <ToastProvider>
      <AuthProvider fetchFn={o.fetchFn}>
        <MemoryRouter initialEntries={[o.path]}>
          <Routes>
            <Route path={o.route} element={element} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ToastProvider>,
  );
}
