import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon, Spinner, type IconName } from './Icon';

const APP_NAME = 'Event Ticketing';

/** React 19 hoists <title> into <head>. */
export function PageTitle({ title }: { title: string }) {
  return <title>{`${title} · ${APP_NAME}`}</title>;
}

interface PageHeaderProps {
  title: ReactNode;
  eyebrow?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, eyebrow, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {eyebrow !== undefined && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {subtitle !== undefined && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions !== undefined && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="back-link">
      <Icon name="arrowLeft" size={16} />
      {children}
    </Link>
  );
}

interface EmptyStateProps {
  icon: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon, title, children, action }: EmptyStateProps) {
  return (
    <div className="empty-state">
      <span className="icon-tile">
        <Icon name={icon} size={22} />
      </span>
      <h2>{title}</h2>
      {children !== undefined && <p>{children}</p>}
      {action}
    </div>
  );
}

interface StatusPageProps {
  code?: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}

/** Full-page outcome: not found, not available, crashed. */
export function StatusPage({ code, title, children, actions }: StatusPageProps) {
  return (
    <section className="status-page">
      {code !== undefined && (
        <span className="status-code" aria-hidden="true">
          {code}
        </span>
      )}
      <h1>{title}</h1>
      <p>{children}</p>
      {actions !== undefined && <div className="form-actions">{actions}</div>}
    </section>
  );
}

export function PageLoading({ label }: { label: string }) {
  return (
    <div className="page-loading" role="status">
      <Spinner />
      {label}
    </div>
  );
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy()} aria-live="polite">
      <Icon name={copied ? 'check' : 'copy'} size={15} />
      {copied ? 'Copied' : label}
    </button>
  );
}
