import { useSearchParams } from 'react-router';
import { Icon } from './Icon';

export function Pagination({ offset, limit, total }: { offset: number; limit: number; total: number }) {
  const [params, setParams] = useSearchParams();

  if (total <= limit) {
    return null;
  }

  function go(nextOffset: number) {
    const next = new URLSearchParams(params);

    if (nextOffset === 0) {
      next.delete('offset');
    } else {
      next.set('offset', String(nextOffset));
    }

    setParams(next);
  }

  const first = offset + 1;
  const last = Math.min(offset + limit, total);

  return (
    <nav className="pagination" aria-label="Pages">
      <span className="tabular">
        {first}–{last} of {total}
      </span>
      <div className="form-actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={offset === 0}
          onClick={() => go(Math.max(0, offset - limit))}
        >
          <Icon name="arrowLeft" size={15} />
          Previous
        </button>
        <button type="button" className="btn btn-sm" disabled={offset + limit >= total} onClick={() => go(offset + limit)}>
          Next
          <Icon name="arrowRight" size={15} />
        </button>
      </div>
    </nav>
  );
}
