import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { describeError, fieldErrors, isStatus } from '../api/errors';
import { RestoringSession } from '../auth/RequireAuth';
import { AuthCard } from '../components/AuthCard';
import { useAuth } from '../auth/useAuth';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

interface LoginLocationState {
  from?: string;
  email?: string;
  notice?: string;
}

function readState(state: unknown): LoginLocationState {
  if (typeof state !== 'object' || state === null) {
    return {};
  }

  const candidate = state as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

  return { from: text(candidate.from), email: text(candidate.email), notice: text(candidate.notice) };
}

export function LoginPage() {
  const { state, login } = useAuth();
  const location = useLocation();
  const incoming = readState(location.state);
  const [email, setEmail] = useState(incoming.email ?? '');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(
    incoming.notice === undefined ? null : { kind: 'ok', text: incoming.notice },
  );
  const { busy, run } = useAction();

  // Only same-app paths, so a crafted link cannot bounce the user off-site.
  const target = incoming.from?.startsWith('/') === true && !incoming.from.startsWith('//') ? incoming.from : '/';

  if (state.status === 'restoring') {
    return <RestoringSession />;
  }

  if (state.status === 'authenticated') {
    return <Navigate to={target} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        // On success the auth state flips and the <Navigate> above redirects.
        await login({ email, password });
      } catch (caught: unknown) {
        setErrors(fieldErrors(caught));
        // The server's single message on purpose: being more specific enables account enumeration.
        setOutcome({ kind: 'bad', text: isStatus(caught, 401) ? caught.message : describeError(caught) });
      }
    });
  }

  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back. Sign in to hold and pay for tickets."
      footer={
        <>
          New here?{' '}
          <Link to="/register" state={location.state}>
            Create an account
          </Link>
          {' · '}
          <Link to="/forgot-password">Forgot your password?</Link>
        </>
      }
    >
      <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <OutcomeMessage outcome={outcome} />
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          value={email}
          error={errors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? (
            <>
              <Spinner />
              Signing in…
            </>
          ) : (
            'Sign in'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
