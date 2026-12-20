import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AccountPage } from './account/AccountPage';
import { adminRoute } from './admin/adminRoute';
import { AppRoutes, type AppRoute } from './app/Router';
import { AuthProvider } from './auth/AuthProvider';
import { LoginPage } from './auth/LoginPage';
import { RegisterPage } from './auth/RegisterPage';
import { ToastProvider } from './components/Toast';
import { CreateEventPage } from './events/CreateEventPage';
import { EventListPage } from './events/EventListPage';
import { EventPage } from './events/EventPage';
import { ManagePage } from './events/ManagePage';
import { NotificationsBell } from './notifications/NotificationsBell';
import { NotificationsPage } from './notifications/NotificationsPage';
import { NotificationsProvider } from './notifications/NotificationsProvider';
import './i18n';
import './styles.css';

const queryClient = new QueryClient();

/** Pages of R§14 added by their stories (T040 `extraRoutes`). */
const routes: AppRoute[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  { path: '/account', element: <AccountPage />, auth: 'user' },
  { path: '/', element: <EventListPage /> },
  { path: '/events/new', element: <CreateEventPage />, auth: 'user' },
  { path: '/events/:id', element: <EventPage /> },
  { path: '/events/:id/manage', element: <ManagePage />, auth: 'user' },
  { path: '/notifications', element: <NotificationsPage />, auth: 'user' },
  adminRoute,
];

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ToastProvider>
          <NotificationsProvider>
            <BrowserRouter>
              <AppRoutes extraRoutes={routes} bell={<NotificationsBell />} />
            </BrowserRouter>
          </NotificationsProvider>
        </ToastProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
