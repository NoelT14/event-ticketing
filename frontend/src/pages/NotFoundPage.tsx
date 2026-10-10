import { Link } from 'react-router';
import { PageTitle, StatusPage } from '../components/Page';

export function NotFoundPage() {
  return (
    <>
      <PageTitle title="Not found" />
      <StatusPage
        code="404"
        title="Not found"
        actions={
          <Link to="/" className="btn btn-primary">
            Back to events
          </Link>
        }
      >
        This page does not exist, or it is not available to you.
      </StatusPage>
    </>
  );
}
