import { Route, Routes } from 'react-router-dom';
import { NotFoundPage } from '../pages/NotFoundPage';
import './admin.css';
import { AdminLayout } from './AdminLayout';
import { AuditPage } from './AuditPage';
import { DashboardPage } from './DashboardPage';
import { EventsPage } from './EventsPage';
import { MessagesPage } from './MessagesPage';
import { UsersPage } from './UsersPage';

/**
 * Everything under `/admin` (contracts §Web routes). `users/:id?` and `events/:id?` keep one page mounted when the
 * drawer opens, so the list, its filters and its selection survive.
 */
export default function AdminRoutes() {
  return (
    <AdminLayout>
      <Routes>
        <Route index element={<DashboardPage />} />
        <Route path="users/:id?" element={<UsersPage />} />
        <Route path="events/:id?" element={<EventsPage />} />
        <Route path="messages" element={<MessagesPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AdminLayout>
  );
}
