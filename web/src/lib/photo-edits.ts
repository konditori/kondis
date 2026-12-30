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

/** How many photos are saved at once: enough to hide the round trips, and it leaves the browser connections. */
const AT_ONCE = 4;

/**
 * Saves the changes, a few photos at a time: first every removal, then every move. Each request is about one photo
 * and names its final place, so the order they arrive in does not matter. After a failure no more are sent, and it
 * is thrown once the ones already on their way have ended, so that what the server has then stays as it is.
 */
export async function sendPhotoChanges(
  { remove, reorder }: PhotoChanges,
  requests: {
    remove: (id: string) => Promise<unknown>;
    reorder: (photo: OrderedPhoto) => Promise<unknown>;
  },
): Promise<void> {
  await sendEach(remove, requests.remove);
  await sendEach(reorder, requests.reorder);
}

async function sendEach<T>(
  items: readonly T[],
  send: (item: T) => Promise<unknown>,
): Promise<void> {
  const waiting = items.values();
  const failures: unknown[] = [];
  // Each sender takes the next item from the one iterator they share.
  const sender = async () => {
    for (const item of waiting) {
      try {
        await send(item);
      } catch (cause) {
        failures.push(cause);
      }
      if (failures.length) return;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, sender));
  if (failures.length) throw failures[0];
}
