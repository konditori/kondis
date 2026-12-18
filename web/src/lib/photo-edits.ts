/** A photo as the editor needs it: which one, and where the server has it in the order. */
export type OrderedPhoto = { id: string; sortOrder: number };

/** What saving the photo editor asks of the server. */
export type PhotoChanges = {
  /** The photos the athlete removed. */
  remove: string[];
  /** The photos whose place changed, each with its new sort order. */
  reorder: OrderedPhoto[];
};

/**
 * The requests that turn the activity's photos into the ones the athlete kept, in the order they left them.
 * When the kept photos are still in their old order, the server's sort orders stand, gaps and all; once the
 * order changes, the kept photos are numbered from zero and only those whose number moved are sent.
 */
export function photoChanges(
  original: readonly OrderedPhoto[],
  kept: readonly string[],
): PhotoChanges {
  const keptIds = new Set(kept);
  const remove = original
    .filter((photo) => !keptIds.has(photo.id))
    .map((photo) => photo.id);
  const known = new Map(original.map((photo) => [photo.id, photo]));
  const order = kept.filter((id) => known.has(id));
  const before = original
    .map((photo) => photo.id)
    .filter((id) => keptIds.has(id));
  if (order.every((id, index) => before[index] === id)) {
    return { remove, reorder: [] };
  }
  const reorder = order.flatMap((id, sortOrder) =>
    known.get(id)!.sortOrder === sortOrder ? [] : [{ id, sortOrder }],
  );
  return { remove, reorder };
}

/** The list with the item at `from` moved to `to`, both clamped to the list. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}
