import { useId, type InputHTMLAttributes } from 'react';
import { Icon } from './Icon';

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  error?: string;
  hint?: string;
}

function describedBy(...ids: (string | null)[]): string | undefined {
  const joined = ids.filter((id) => id !== null).join(' ');

  return joined === '' ? undefined : joined;
}

export function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <small id={id} className="field-error">
      <Icon name="alert" size={14} />
      {children}
    </small>
  );
}

/** A labelled input with its error and hint wired to it for screen readers. */
export function Field({ label, error, hint, ...input }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-invalid={error !== undefined}
        aria-describedby={describedBy(hint === undefined ? null : hintId, error === undefined ? null : errorId)}
        {...input}
      />
      {hint !== undefined && error === undefined && (
        <small id={hintId} className="field-hint">
          {hint}
        </small>
      )}
      {error !== undefined && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

interface TextAreaFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  error?: string;
  placeholder?: string;
}

export function TextAreaField({ label, value, onChange, maxLength, error, placeholder }: TextAreaFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={4}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => onChange(event.target.value)}
      />
      {error !== undefined && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}
