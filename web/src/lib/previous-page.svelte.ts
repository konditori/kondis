import { afterNavigate } from "$app/navigation";

/**
 * The page this one was opened from inside the app, for its back link, or the
 * feed when it was opened directly. Call while the component initialises.
 */
export function previousPage(): { readonly href: string } {
  let href = $state("/");
  afterNavigate(({ from, to }) => {
    if (from && from.url.pathname !== to?.url.pathname)
      href = from.url.pathname + from.url.search;
  });
  return {
    get href() {
      return href;
    },
  };
}
