import { useSearchParams } from 'react-router';

export const PAGE_SIZE = 20;

/** Reads `?offset=` from the URL so a page is linkable and survives reload. */
export function useOffset(): number {
  const [params] = useSearchParams();
  const raw = Number(params.get('offset') ?? '0');

  return Number.isInteger(raw) && raw >= 0 ? raw : 0;
}
