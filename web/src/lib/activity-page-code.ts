import { preloadCode } from "$app/navigation";

/** The page asks for its photos and map tiles a little after its scripts came, so nothing may have come for this long. */
const QUIET_MS = 500;
/** Browsers load lazy images about this far below the view. They leave the ones after that until someone scrolls. */
const LOADED_AHEAD_PX = 1250;

function isLoading(image: HTMLImageElement) {
  if (image.complete) return false;
  const { top, bottom } = image.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight + LOADED_AHEAD_PX;
}

/**
 * Gets the scripts of the activity page once the open page has all it shows. Otherwise the first activity someone opens
 * waits for some 25 files, and over HTTP/1.1 its data waits behind them. Only the scripts: `activityListPreload` says
 * why the data waits for the press. Returns the cleanup.
 */
export function preloadActivityPage(): () => void {
  // SvelteKit preloads nothing either when the browser saves data.
  const { connection } = navigator as { connection?: { saveData?: boolean } };
  if (connection?.saveData) return () => {};
  let before = -1;
  let timer: ReturnType<typeof setTimeout>;
  const look = () => {
    const loaded = performance.getEntriesByType("resource").length;
    if (
      loaded === before &&
      document.readyState === "complete" &&
      ![...document.images].some(isLoading)
    ) {
      // Opening an activity then asks for them, and loads a whole document when they are gone.
      preloadCode("/activities/[id]").catch(() => {});
      return;
    }
    before = loaded;
    timer = setTimeout(look, QUIET_MS);
  };
  look();
  return () => clearTimeout(timer);
}
