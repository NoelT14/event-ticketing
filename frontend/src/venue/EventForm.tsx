import { useState, type FormEvent } from 'react';
import { describeError, fieldErrors } from '../api/errors';
import type { EventInput } from '../api/events';
import type { EventResponse } from '../api/types';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field, TextAreaField } from '../components/Field';
import { Spinner } from '../components/Icon';
import { fromLocalInput, toLocalInput } from '../format';
import { useAction } from '../hooks/useAction';

interface EventFormProps {
  initial?: EventResponse;
  submitLabel: string;
  onSubmit: (input: EventInput) => Promise<string>;
  onCancel?: () => void;
}

export function EventForm({ initial, submitLabel, onSubmit, onCancel }: EventFormProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [startsAt, setStartsAt] = useState(initial === undefined ? '' : toLocalInput(initial.startsAt));
  const [endsAt, setEndsAt] = useState(initial === undefined ? '' : toLocalInput(initial.endsAt));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    const missing: Record<string, string> = {};

    if (startsAt === '') {
      missing.startsAt = 'Required.';
    }

    if (endsAt === '') {
      missing.endsAt = 'Required.';
    }

    if (Object.keys(missing).length > 0) {
      setErrors(missing);

      return;
    }

    const input: EventInput = { name, startsAt: fromLocalInput(startsAt), endsAt: fromLocalInput(endsAt) };

    // Omitted when blank on create; sent on edit so it can be cleared.
    if (description !== '' || initial !== undefined) {
      input.description = description;
    }

    await run(async () => {
      try {
        setOutcome({ kind: 'ok', text: await onSubmit(input) });
      } catch (caught: unknown) {
        const mapped = fieldErrors(caught);

        // The date-order rule is a plain 400 with no details; it belongs next to endsAt.
        if (caught instanceof Error && caught.message === 'endsAt must be after startsAt') {
          mapped.endsAt = 'The end must be after the start.';
        }

        setErrors(mapped);
        setOutcome({ kind: 'bad', text: describeError(caught) });
      }
    });
  }

  return (
    <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <Field
        label="Name"
        required
        maxLength={200}
        placeholder="e.g. Friday Night Jazz"
        value={name}
        error={errors.name}
        onChange={(e) => setName(e.target.value)}
      />
      <TextAreaField
        label="Description (optional)"
        maxLength={2000}
        placeholder="What should people know before they buy?"
        value={description}
        error={errors.description}
        onChange={setDescription}
      />
      <div className="form-grid-2">
        <Field
          label="Starts"
          type="datetime-local"
          required
          value={startsAt}
          error={errors.startsAt}
          hint="Your local time."
          onChange={(e) => setStartsAt(e.target.value)}
        />
        <Field
          label="Ends"
          type="datetime-local"
          required
          value={endsAt}
          error={errors.endsAt}
          onChange={(e) => setEndsAt(e.target.value)}
        />
      </div>
      <OutcomeMessage outcome={outcome} />
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy && <Spinner />}
          {busy ? 'Saving…' : submitLabel}
        </button>
        {onCancel !== undefined && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
