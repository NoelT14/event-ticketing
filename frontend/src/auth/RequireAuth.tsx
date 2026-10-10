import { Navigate, Outlet, useLocation } from 'react-router';
import type { Role } from '../api/types';
import { PageLoading } from '../components/Page';
import { NotFoundPage } from '../pages/NotFoundPage';
import { useAuth } from './useAuth';

export function RestoringSession() {
  return <PageLoading label="Restoring your session…" />;
}

export function RequireAuth() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'restoring') {
    return <RestoringSession />;
  }

  if (state.status === 'anonymous') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }

  return <Outlet />;
}

/** Not found, not forbidden: mirrors the server. Convenience only; the API enforces it. */
export function RequireRole({ roles }: { roles: Role[] }) {
  const { state } = useAuth();

  if (state.status === 'restoring') {
    return <RestoringSession />;
  }

  if (state.status !== 'authenticated' || !roles.includes(state.user.role)) {
    return <NotFoundPage />;
  }

  return <Outlet />;
}
