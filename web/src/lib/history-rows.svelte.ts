import { snapshot } from "$app/navigation";
import { onNearEnd } from "#lib/near-end.ts";

const pageSize = 50;

/**
 * How much of a long history to list. It can have thousands of rows, so only
 * the latest are listed until the end of the list comes near. Another `key`
 * starts over. Back from an activity, the list is as long as it was and at the
 * same place; `id` names it among the page's snapshots. Call while the
 * component initialises.
 */
export function historyRows(
  id: string,
  key: () => string,
  total: () => number,
) {
  const currentKey = $derived(key());
  let shown = $derived.by(() => {
    void currentKey;
    return pageSize;
  });
  let end = $state<HTMLElement | null>(null);
  const showMore = () => (shown += pageSize);
  $effect(() => {
    void shown;
    if (end) return onNearEnd(end, showMore);
  });

  snapshot({
    id,
    capture: () => ({ shown, scrollY }),
    restore: (value) => {
      shown = value.shown;
      // SvelteKit has already scrolled, but the list was too short to reach that far until its rows are back.
      requestAnimationFrame(() =>
        scrollTo({ top: value.scrollY, behavior: "instant" }),
      );
    },
  });

  return {
    /** How many of the latest rows to list. */
    get shown() {
      return shown;
    },
    get more() {
      return total() > shown;
    },
    /** An element after the list, there while it has more. */
    get end() {
      return end;
    },
    set end(element) {
      end = element;
    },
    showMore,
    /** Lists more of the rows down to row `index`, counted from the oldest, which the chart has been moved to.
        The chart asks again until its row is there, so a long way takes a few frames instead of holding up
        the page. */
    showRow(index: number) {
      if (index >= 0 && total() - index > shown) shown += 4 * pageSize;
    },
  };
}
