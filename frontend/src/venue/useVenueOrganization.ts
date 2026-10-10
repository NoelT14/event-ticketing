import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/useAuth';

/**
 * Which organization the venue screens act on. An organizer's comes from the session;
 * an admin, who belongs to none, picks one with `?org=`. The server checks either way.
 */
export function useVenueOrganization(): { organizationId: string | null; query: string } {
  const { state } = useAuth();
  const [params] = useSearchParams();
  const own = state.status === 'authenticated' ? state.user.organizationId : null;
  const requested = params.get('org');

  if (own !== null) {
    return { organizationId: own, query: '' };
  }

  if (state.status === 'authenticated' && state.user.role === 'ADMIN' && requested !== null && requested !== '') {
    return { organizationId: requested, query: `?org=${encodeURIComponent(requested)}` };
  }

  return { organizationId: null, query: '' };
}
