export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export function paginated<T>(
  items: T[],
  total: number,
  query: { limit: number; offset: number },
): Paginated<T> {
  return { items, total, limit: query.limit, offset: query.offset };
}
