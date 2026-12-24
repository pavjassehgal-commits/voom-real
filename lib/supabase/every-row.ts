type PageOfRows<T> = { data: T[] | null; error: { message: string } | null };
const PAGE_OF_ROWS = 1000;

/** The database service returns at most 1,000 rows and doesn't say when it stopped, so a list that can grow is read page by page. The query needs a fixed order. */
export async function everyRow<T>(page: (from: number, to: number) => PromiseLike<PageOfRows<T>>): Promise<PageOfRows<T>> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_OF_ROWS) {
    const { data, error } = await page(from, from + PAGE_OF_ROWS - 1);
    // Part of a list is never returned as if it were all of it.
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE_OF_ROWS) return { data: rows, error: null };
  }
}
