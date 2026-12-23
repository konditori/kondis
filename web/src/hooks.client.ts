import { loadCatalog } from "#lib/i18n.ts";

/** SvelteKit waits for this before it hydrates the page. */
export const init = loadCatalog;
