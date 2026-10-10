import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { register } from '../api/auth';
import { describeError, fieldErrors } from '../api/errors';
import { RestoringSession } from '../auth/RequireAuth';
import { useAuth } from '../auth/useAuth';
import { AuthCard } from '../components/AuthCard';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

export function RegisterPage() {
  const { state } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();

  if (state.status === 'restoring') {
    return <RestoringSession />;
  }

  if (state.status === 'authenticated') {
    return <Navigate to="/" replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        const user = await register({ email, password });
        const from: unknown = (location.state as { from?: unknown } | null)?.from;
        await navigate('/login', {
          state: { email: user.email, from, notice: 'Account created. Sign in to continue.' },
        });
      } catch (caught: unknown) {
        setErrors(fieldErrors(caught));
        setOutcome({ kind: 'bad', text: describeError(caught) });
      }
    });
  }

  return (
    <AuthCard
      title="Create an account"
      subtitle="New accounts start with a credit balance to spend on tickets."
      footer={
        <>
          Already registered?{' '}
          <Link to="/login" state={location.state}>
            Sign in
          </Link>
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
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
          hint="At least 12 characters."
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? (
            <>
              <Spinner />
              Creating account…
            </>
          ) : (
            'Create account'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
