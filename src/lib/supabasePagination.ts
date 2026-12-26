export const SUPABASE_PAGE_SIZE = 1000;
export const SUPABASE_MAX_PAGES = 50; // Safety ceiling: 50,000 rows per paginated fetch

export interface PaginatedResult<T> {
  rows: T[];
  truncated: boolean;
  error: any;
}

/**
 * Fetches rows from Supabase in deterministic chunks of `pageSize` (default 1,000)
 * using `.range(from, to)` so Supabase's default PostgREST `max_rows` cap never
 * silently drops older records. Callers MUST include a unique tie-breaker column
 * (e.g. `id`) in `.order(...)` for consistent page boundaries.
 */
export async function fetchAllSupabasePages<T = any>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize: number = SUPABASE_PAGE_SIZE,
  maxPages: number = SUPABASE_MAX_PAGES
): Promise<PaginatedResult<T>> {
  const rows: T[] = [];

  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await buildQuery(from, to);

    if (error) {
      return { rows, truncated: true, error };
    }

    const batch = data || [];
    rows.push(...batch);

    if (batch.length < pageSize) {
      return { rows, truncated: false, error: null };
    }
  }

  // Hit maxPages with a full final batch — result set may be incomplete
  return { rows, truncated: true, error: null };
}
