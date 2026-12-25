/**
 * Calls `more` when `end`, an element after the rows loaded so far, comes near the screen. It is called once
 * for each time that happens, so observe the end again after adding rows. Returns the cleanup.
 */
export function onNearEnd(end: Element, more: () => void) {
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) more();
    },
    { rootMargin: "600px 0px" },
  );
  observer.observe(end);
  return () => observer.disconnect();
}
