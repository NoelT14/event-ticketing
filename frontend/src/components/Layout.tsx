import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/useAuth';
import { formatCredits } from '../format';
import { useAction } from '../hooks/useAction';
import { Icon } from './Icon';

export function Layout() {
  const { state, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { busy: signingOut, run } = useAction();
  const role = state.status === 'authenticated' ? state.user.role : null;
  const onEvents = location.pathname === '/' || location.pathname.startsWith('/events/');

  async function signOut() {
    await run(async () => {
      // Leave first: dropping the session on a guarded page would bounce through /login?from=.
      await navigate('/');
      await logout().catch(() => undefined);
    });
  }

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="header-inner">
          <Link to="/" className="brand">
            <span className="brand-mark">
              <Icon name="ticket" size={18} />
            </span>
            <span className="brand-name">Event Ticketing</span>
          </Link>

          <nav className="main-nav" aria-label="Main">
            <NavLink to="/" className={onEvents ? 'active' : undefined}>
              <Icon name="calendar" size={16} />
              Events
            </NavLink>
            {state.status === 'authenticated' && (
              <NavLink to="/reservations">
                <Icon name="ticket" size={16} />
                My reservations
              </NavLink>
            )}
            {(role === 'ORGANIZER' || role === 'ADMIN') && (
              <NavLink to="/venue">
                <Icon name="building" size={16} />
                Venue
              </NavLink>
            )}
            {role === 'ADMIN' && (
              <NavLink to="/admin">
                <Icon name="shield" size={16} />
                Admin
              </NavLink>
            )}
          </nav>

          <div className="session" data-status={state.status}>
            {state.status === 'restoring' && <div className="skeleton session-skeleton" aria-label="Restoring session" />}

            {state.status === 'anonymous' && (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm">
                  Sign in
                </Link>
                <Link to="/register" className="btn btn-primary btn-sm">
                  Create account
                </Link>
              </>
            )}

            {state.status === 'authenticated' && (
              <>
                <span className="credits-chip" title="Your balance as of the last update. Confirming a reservation decides.">
                  <Icon name="coins" size={15} />
                  <span className="credits">{formatCredits(state.user.credits)}</span>
                </span>
                <div className="user-chip">
                  <span className="avatar" aria-hidden="true">
                    {state.user.email.charAt(0)}
                  </span>
                  <span className="user-text">
                    <span className="user-email">{state.user.email}</span>
                    <span className="user-role">{state.user.role}</span>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  title="Sign out"
                  disabled={signingOut}
                  onClick={() => void signOut()}
                >
                  <Icon name="logOut" size={16} />
                  <span className="visually-hidden">Sign out</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="main" className="site-main">
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <span>Event Ticketing</span>
          <span>Prices are in credits, an internal currency. No real money is charged.</span>
        </div>
      </footer>
    </>
  );
}
