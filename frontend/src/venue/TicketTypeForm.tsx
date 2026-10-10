import { useState, type FormEvent } from 'react';
import { describeError, fieldErrors, isStatus } from '../api/errors';
import type { TicketTypeInput } from '../api/events';
import type { TicketTypeResponse } from '../api/types';
import { OutcomeMessage, type Outcome } from '../components/Feedback';
import { Field } from '../components/Field';
import { Spinner } from '../components/Icon';
import { useAction } from '../hooks/useAction';

interface TicketTypeFormProps {
  initial?: TicketTypeResponse;
  submitLabel: string;
  onSubmit: (input: TicketTypeInput) => Promise<string>;
}

export function TicketTypeForm({ initial, submitLabel, onSubmit }: TicketTypeFormProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [price, setPrice] = useState(initial === undefined ? '' : String(initial.priceCredits));
  const [quantity, setQuantity] = useState(initial === undefined ? '' : String(initial.quantityTotal));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { busy, run } = useAction();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setOutcome(null);

    await run(async () => {
      try {
        setOutcome({
          kind: 'ok',
          text: await onSubmit({ name, priceCredits: Number(price), quantityTotal: Number(quantity) }),
        });

        if (initial === undefined) {
          setName('');
          setPrice('');
          setQuantity('');
        }
      } catch (caught: unknown) {
        const mapped = fieldErrors(caught);

        // Both arrive without details[]; the message is the only signal, so place it by hand.
        if (isStatus(caught, 400) && caught.message.startsWith('Cannot reduce capacity')) {
          mapped.quantityTotal = caught.message;
        }

        if (isStatus(caught, 409) && caught.message === 'Ticket type name already taken') {
          mapped.name = 'This event already has a ticket type with that name.';
        }

        setErrors(mapped);

        if (Object.keys(mapped).length === 0) {
          setOutcome({ kind: 'bad', text: describeError(caught) });
        }
      }
    });
  }

  return (
    <form className="form" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <Field
        label="Tier name"
        required
        maxLength={100}
        placeholder="e.g. General"
        value={name}
        error={errors.name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="form-grid-2 is-tight">
        <Field
          label="Price (credits)"
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          required
          value={price}
          error={errors.priceCredits}
          onChange={(e) => setPrice(e.target.value)}
        />
        <Field
          label="Capacity"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          required
          value={quantity}
          error={errors.quantityTotal}
          onChange={(e) => setQuantity(e.target.value)}
        />
      </div>
      <OutcomeMessage outcome={outcome} />
      <div className="form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy && <Spinner />}
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
