/** Fill a visible page, not just a raw page containing other workspaces.
 * Bound scanning so sparse history cannot produce an unlimited read loop.
 */
export async function fillInboxPage<T extends { id: string }, C>(
  cursor: C | null,
  fetchPage: (cursor: C | null, size: number) => Promise<{ data: T[]; nextCursor: C | null }>,
  stillCurrent: () => boolean,
  target = 25,
) {
  const data: T[] = [];
  const seen = new Set<string>();
  let nextCursor = cursor;
  for (let scan = 0; scan < 40 && stillCurrent(); scan++) {
    const page = await fetchPage(nextCursor, target - data.length);
    if (!stillCurrent()) break;
    for (const row of page.data) {
      if (!seen.has(row.id)) { seen.add(row.id); data.push(row); }
    }
    const previous = nextCursor;
    nextCursor = page.nextCursor;
    if (!nextCursor || data.length >= target || JSON.stringify(previous) === JSON.stringify(nextCursor)) break;
  }
  return { data, nextCursor };
}
