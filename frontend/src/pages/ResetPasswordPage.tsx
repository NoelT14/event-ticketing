import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { confirmPasswordReset } from '../api/auth';
import { describeError, fieldErrors, isStatus } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { AuthCard } from '../components/AuthCard';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

const DEAD_LINK = 'This reset link is invalid, already used or expired. Ask for a new one.';

function tokenIn(hash: string): string | null {
  const token = new URLSearchParams(hash.slice(1)).get('token');

  return token === null || token === '' ? null : token;
}

export function ResetPasswordPage() {
  const { state, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // Read once; the effect below then drops it from the address bar and the history entry.
  const [token] = useState(() => tokenIn(location.hash));
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(token === null ? { kind: 'bad', text: DEAD_LINK } : null);
  const { busy, run } = useAction();

  useEffect(() => {
    if (location.hash !== '') {
      void navigate(location.pathname, { replace: true });
    }
  }, [location.hash, location.pathname, navigate]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (token === null) {
      return;
    }

    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        await confirmPasswordReset(token, password);

        // The server ended every session of the account, this tab's included.
        if (state.status === 'authenticated') {
          await logout();
        }

        await navigate('/login', { state: { notice: 'Password changed. Sign in with the new one.' } });
      } catch (caught: unknown) {
        const fields = fieldErrors(caught);

        setErrors(fields);
        // A 400 that is not about the password is the server's one refusal: the link is dead.
        setOutcome({
          kind: 'bad',
          text: isStatus(caught, 400) && fields.password === undefined ? DEAD_LINK : describeError(caught),
        });
      }
    });
  }

  return (
    <AuthCard
      title="Choose a new password"
      subtitle="Every device signed in to this account will be signed out."
      footer={
        <>
          Need a new link? <Link to="/forgot-password">Ask again</Link>
        </>
      }
    >
      <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <OutcomeMessage outcome={outcome} />
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
          hint="At least 12 characters."
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || token === null}>
          {busy ? (
            <>
              <Spinner />
              Saving…
            </>
          ) : (
            'Set new password'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
