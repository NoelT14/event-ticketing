import { createBrowserRouter } from 'react-router';
import { RequireAuth, RequireRole } from './auth/RequireAuth';
import { Layout } from './components/Layout';
import { AdminPage } from './pages/AdminPage';
import { EventDetailPage } from './pages/EventDetailPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { RouteErrorPage } from './pages/RouteErrorPage';
import { VenueEventPage } from './pages/VenueEventPage';
import { VenuePage } from './pages/VenuePage';

export const router = createBrowserRouter([
  {
    Component: Layout,
    children: [
      {
        // Pathless so the boundary renders inside the layout and the header survives a crash.
        ErrorBoundary: RouteErrorPage,
        children: [
          { index: true, Component: HomePage },
          { path: 'events/:id', Component: EventDetailPage },
          { path: 'login', Component: LoginPage },
          { path: 'register', Component: RegisterPage },
          { path: 'forgot-password', Component: ForgotPasswordPage },
          { path: 'reset-password', Component: ResetPasswordPage },
          {
            Component: RequireAuth,
            children: [
              { path: 'reservations', Component: ReservationsPage },
              {
                element: <RequireRole roles={['ORGANIZER', 'ADMIN']} />,
                children: [
                  { path: 'venue', Component: VenuePage },
                  { path: 'venue/events/:id', Component: VenueEventPage },
                ],
              },
              {
                element: <RequireRole roles={['ADMIN']} />,
                children: [{ path: 'admin', Component: AdminPage }],
              },
            ],
          },
          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },
]);
