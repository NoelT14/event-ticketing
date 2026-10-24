import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { requestPasswordReset } from '../api/auth';
import { describeError, fieldErrors } from '../api/errors';
import { AuthCard } from '../components/AuthCard';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        await requestPasswordReset(email);
        // The same sentence for every address: the server never says whether an account exists.
        setOutcome({ kind: 'ok', text: 'If an account uses that address, a reset link is on its way. Check your inbox.' });
      } catch (caught: unknown) {
        setErrors(fieldErrors(caught));
        setOutcome({ kind: 'bad', text: describeError(caught) });
      }
    });
  }

  return (
    <AuthCard
      title="Reset your password"
      subtitle="Enter your email and we will send you a link to choose a new password."
      footer={
        <>
          Remembered it? <Link to="/login">Sign in</Link>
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
        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? (
            <>
              <Spinner />
              Sending…
            </>
          ) : (
            'Send reset link'
          )}
        </button>
      </form>
    </AuthCard>
  );
}
