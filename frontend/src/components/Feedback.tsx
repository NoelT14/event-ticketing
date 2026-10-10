import type { ReactNode } from 'react';
import { describeError } from '../api/errors';
import { Icon, type IconName } from './Icon';

type Tone = 'success' | 'danger' | 'warning' | 'info';

const TONE_ICON: Record<Tone, IconName> = {
  success: 'checkCircle',
  danger: 'alert',
  warning: 'alert',
  info: 'info',
};

export function Alert({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={TONE_ICON[tone]} size={18} />
      <div className="alert-body">{children}</div>
    </div>
  );
}

export function ErrorMessage({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <Alert tone="danger">
      <p>{describeError(error)}</p>
      {onRetry !== undefined && (
        <div>
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </Alert>
  );
}

export type Outcome = { kind: 'ok' | 'bad'; text: string } | null;

export function OutcomeMessage({ outcome, children }: { outcome: Outcome; children?: ReactNode }) {
  if (outcome === null) {
    return null;
  }

  return (
    <Alert tone={outcome.kind === 'ok' ? 'success' : 'danger'}>
      <p>{outcome.text}</p>
      {outcome.kind === 'ok' && children}
    </Alert>
  );
}
