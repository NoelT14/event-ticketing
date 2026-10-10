import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { describeError, fieldErrors } from '../api/errors';
import { assignOrganizer, createOrganization, getOrganization, grantCredits, renameOrganization } from '../api/organizations';
import { useAuth } from '../auth/useAuth';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Icon, Spinner, type IconName } from '../components/Icon';
import { CopyButton, PageHeader, PageTitle } from '../components/Page';
import { formatCredits } from '../format';
import { useAction } from '../hooks/useAction';

/** Shared plumbing for the operator forms: one request at a time, errors mapped to fields. */
function useOperatorForm() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>, action: () => Promise<string>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        setOutcome({ kind: 'ok', text: await action() });
      } catch (caught: unknown) {
        setErrors(fieldErrors(caught));
        setOutcome({ kind: 'bad', text: describeError(caught) });
      }
    });
  }

  return { errors, outcome, busy, submit };
}

function Panel({ icon, title, description, children }: { icon: IconName; title: string; description: string; children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <span className="icon-tile">
          <Icon name={icon} size={20} />
        </span>
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function Submit({ busy, children }: { busy: boolean; children: string }) {
  return (
    <div className="form-actions">
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy && <Spinner />}
        {children}
      </button>
    </div>
  );
}

export function AdminPage() {
  return (
    <>
      <PageTitle title="Admin" />
      <PageHeader
        eyebrow="Operator"
        title="Admin"
        subtitle="Set up organizations, appoint organizers and top up balances. The API has no user search, so users are identified by id; each user can copy theirs from My reservations."
      />
      <div className="admin-grid">
        <CreateOrganization />
        <RenameOrganization />
        <PromoteOrganizer />
        <GrantCredits />
      </div>
    </>
  );
}

function CreateOrganization() {
  const [name, setName] = useState('');
  const [createdId, setCreatedId] = useState<string | null>(null);
  const form = useOperatorForm();

  return (
    <Panel icon="building" title="Create an organization" description="A venue that organizers can publish events under.">
      <form
        className="form"
        noValidate
        onSubmit={(event) =>
          void form.submit(event, async () => {
            const created = await createOrganization(name);
            setCreatedId(created.id);
            setName('');

            return `Created ${created.name}.`;
          })
        }
      >
        <Field
          label="Name"
          required
          maxLength={200}
          placeholder="e.g. Harbour Hall"
          value={name}
          error={form.errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <OutcomeMessage outcome={form.outcome} />
        {createdId !== null && (
          <div className="result-box">
            <span className="muted">New organization id</span>
            <div className="copy-value">
              <code>{createdId}</code>
              <CopyButton value={createdId} />
            </div>
            <Link to={`/venue?org=${createdId}`}>
              Open its venue <Icon name="arrowRight" size={14} />
            </Link>
          </div>
        )}
        <Submit busy={form.busy}>Create</Submit>
      </form>
    </Panel>
  );
}

function RenameOrganization() {
  const [id, setId] = useState('');
  const [currentName, setCurrentName] = useState<string | null>(null);
  const [name, setName] = useState('');
  const lookup = useOperatorForm();
  const rename = useOperatorForm();

  return (
    <Panel icon="pencil" title="Rename an organization" description="Look it up by id, then give it a new, unique name.">
      <div className="stack">
        <form
          className="inline-form"
          noValidate
          onSubmit={(event) =>
            void lookup.submit(event, async () => {
              const found = await getOrganization(id.trim());
              setCurrentName(found.name);
              setName(found.name);

              return `Found ${found.name}.`;
            })
          }
        >
          <Field label="Organization id" required value={id} onChange={(e) => setId(e.target.value)} />
          <button type="submit" className="btn" disabled={lookup.busy}>
            {lookup.busy && <Spinner />}
            Look up
          </button>
        </form>
        <OutcomeMessage outcome={lookup.outcome} />

        {currentName !== null && (
          <form
            className="form"
            noValidate
            onSubmit={(event) =>
              void rename.submit(event, async () => {
                const renamed = await renameOrganization(id.trim(), name);
                setCurrentName(renamed.name);

                return `Renamed to ${renamed.name}.`;
              })
            }
          >
            <Field
              label="New name"
              required
              maxLength={200}
              value={name}
              error={rename.errors.name}
              onChange={(e) => setName(e.target.value)}
            />
            <OutcomeMessage outcome={rename.outcome} />
            <Submit busy={rename.busy}>Rename</Submit>
          </form>
        )}
      </div>
    </Panel>
  );
}

function PromoteOrganizer() {
  const [organizationId, setOrganizationId] = useState('');
  const [userId, setUserId] = useState('');
  const form = useOperatorForm();

  return (
    <Panel icon="userPlus" title="Make a user an organizer" description="They join the organization and can manage its events.">
      <form
        className="form"
        noValidate
        onSubmit={(event) =>
          void form.submit(event, async () => {
            await assignOrganizer(organizationId.trim(), userId.trim());

            return 'Done. They become an organizer of that organization at their next request.';
          })
        }
      >
        <Field label="Organization id" required value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} />
        <Field label="User id" required value={userId} error={form.errors.userId} onChange={(e) => setUserId(e.target.value)} />
        <OutcomeMessage outcome={form.outcome} />
        <Submit busy={form.busy}>Promote</Submit>
      </form>
    </Panel>
  );
}

function GrantCredits() {
  const { state, reloadUser } = useAuth();
  const [userId, setUserId] = useState('');
  const [amount, setAmount] = useState('');
  const form = useOperatorForm();

  return (
    <Panel icon="coins" title="Grant credits" description="Add to a user's balance. Credits are internal; no money moves.">
      <form
        className="form"
        noValidate
        onSubmit={(event) =>
          void form.submit(event, async () => {
            const user = await grantCredits(userId.trim(), Number(amount));

            if (state.status === 'authenticated' && state.user.id === user.id) {
              await reloadUser();
            }

            return `${user.email} now has ${formatCredits(user.credits)}.`;
          })
        }
      >
        <Field label="User id" required value={userId} onChange={(e) => setUserId(e.target.value)} />
        <Field
          label="Amount"
          type="number"
          inputMode="numeric"
          min={1}
          max={1_000_000}
          step={1}
          required
          hint="Between 1 and 1,000,000."
          value={amount}
          error={form.errors.amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <OutcomeMessage outcome={form.outcome} />
        <Submit busy={form.busy}>Grant</Submit>
      </form>
    </Panel>
  );
}
