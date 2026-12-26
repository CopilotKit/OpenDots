import type { Page } from '../server/pages';
/** Reconcile a successful complete page list with locally known pages.
 * Absent rows are removed unless the caller retains them (for example an open
 * document or a page created/updated after this poll started). Local deletion
 * tombstones always win and stale polls never resurrect removed pages. */
export function mergePageSnapshot(
  known: Page[],
  incoming: Page[],
  removed: ReadonlySet<string> = new Set(),
  retained: ReadonlySet<string> = new Set(),
): Page[] {
  const listed = new Set(incoming.map((page) => page.id));
  const pages = new Map(
    known
      .filter(
        (page) =>
          !removed.has(page.id) &&
          (listed.has(page.id) || retained.has(page.id)),
      )
      .map((page) => [page.id, page]),
  );
  for (const page of incoming) {
    if (removed.has(page.id)) continue;
    const previous = pages.get(page.id);
    if (!previous || page.revision > previous.revision)
      pages.set(page.id, page);
  }
  return [...pages.values()];
}
