import { useEffect, useState } from 'react';
import { ApiError, apiGet } from './api/client';
import './App.css';

interface HealthReport {
  status: 'ok' | 'error';
  database: 'up' | 'down';
  uptimeSeconds: number;
}

type HealthState =
  | { kind: 'loading' }
  | { kind: 'ready'; report: HealthReport }
  | { kind: 'failed'; message: string };

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return `${String(error.statusCode)} ${error.message}`;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return 'Unknown error';
}

export default function App() {
  const [state, setState] = useState<HealthState>({ kind: 'loading' });

  useEffect(() => {
    // StrictMode runs effects twice in development. Aborting on cleanup stops
    // the discarded first request from writing state after unmount.
    const controller = new AbortController();

    apiGet<HealthReport>('/health', controller.signal)
      .then((report) => {
        setState({ kind: 'ready', report });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({ kind: 'failed', message: describeError(error) });
      });

    return () => {
      controller.abort();
    };
  }, []);

  return (
    <main className="page">
      <header>
        <h1>Event Ticketing</h1>
        <p className="subtitle">Phase 0 &middot; project setup</p>
      </header>

      <section className="card">
        <h2>API health</h2>

        {state.kind === 'loading' && <p className="muted">Checking&hellip;</p>}

        {state.kind === 'failed' && (
          <p className="bad">
            API unreachable. {state.message}
            <br />
            <span className="muted">
              Is the backend running, and is Postgres up?
            </span>
          </p>
        )}

        {state.kind === 'ready' && (
          <dl className="report">
            <dt>Status</dt>
            <dd className={state.report.status === 'ok' ? 'good' : 'bad'}>
              {state.report.status}
            </dd>

            <dt>Database</dt>
            <dd className={state.report.database === 'up' ? 'good' : 'bad'}>
              {state.report.database}
            </dd>

            <dt>Uptime</dt>
            <dd>{state.report.uptimeSeconds}s</dd>
          </dl>
        )}
      </section>

      <p className="note">
        Fetched from <code>/api/v1/health</code> through the Vite dev proxy, so
        the browser sees a single origin and the API needs no CORS.
      </p>
    </main>
  );
}
