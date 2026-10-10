import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { PageTitle } from './Page';

interface AuthCardProps {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}

export function AuthCard({ title, subtitle, children, footer }: AuthCardProps) {
  return (
    <div className="auth-shell">
      <PageTitle title={title} />
      <section className="card auth-card">
        <header className="auth-header">
          <span className="brand-mark">
            <Icon name="ticket" size={22} />
          </span>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </header>
        {children}
        <footer className="auth-footer">{footer}</footer>
      </section>
    </div>
  );
}
