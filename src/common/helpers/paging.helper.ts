

export interface ListQuery {
  page?: string;
  pageSize?: string;
  search?: string;
  sort?: string;
  withCounts?: string;
  [k: string]: any;
}

export function parsePaging(
  q: ListQuery,
  allowedSort: string[],
  defaultSort = 'createdAt:desc',
) {
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(q.pageSize) || 25));
  const [rawField, rawDir] = String(q.sort || defaultSort).split(':');
  const field = allowedSort.includes(rawField) ? rawField : (defaultSort.split(':')[0] || 'createdAt');
  const dir = rawDir === 'asc' ? 'asc' : 'desc';
  const orderBy: Record<string, 'asc' | 'desc'> = { [field]: dir };
  return {
    skip: (page - 1) * pageSize,
    take: pageSize,
    page,
    pageSize,
    orderBy,
  };
}

export const isPagedRequest = (q?: ListQuery): boolean =>
  Boolean(q && q.page !== undefined && q.page !== '');

export const pagedResult = <T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number,
  extra?: { counts?: Record<string, number> },
) => ({
  items,
  total,
  page,
  pageSize,
  ...(extra?.counts ? { counts: extra.counts } : {}),
});
