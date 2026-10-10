import { useEffect } from 'react';
import { Link, useRouteError } from 'react-router';
import { PageTitle, StatusPage } from '../components/Page';

/** The one error boundary: a render crash anywhere below the header lands here. */
export function RouteErrorPage() {
  const error = useRouteError();

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div role="alert">
      <PageTitle title="Something went wrong" />
      <StatusPage
        title="Something went wrong"
        actions={
          <>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              Reload the page
            </button>
            <Link to="/" className="btn">
              Back to events
            </Link>
          </>
        }
      >
        This page hit an unexpected problem. It has been logged to the console.
      </StatusPage>
    </div>
  );
}
