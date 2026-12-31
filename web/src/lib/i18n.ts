import { browser } from "$app/env";
import { getContext } from "svelte";
import { localeContext, type Locale } from "#lib/locale.ts";
import { isRequestTimeout } from "#lib/request-timeout.ts";
import source from "../../../i18n/en.json";
import swedish from "../../../i18n/sv.json";
import sourceUrl from "../../../i18n/en.json?url";
import swedishUrl from "../../../i18n/sv.json?url";

export type TranslationKey = keyof typeof source;
type Catalog = typeof source;

// The server translates into every language. A browser needs the page's only, so its build leaves the
// catalogs out of the scripts and hooks.client.ts loads the one it needs.
const catalogs: Partial<Record<Locale, Catalog>> = import.meta.env.SSR
  ? { en: source, sv: swedish }
  : {};

// Read once: a browser that translates the page changes its lang, and only this catalog gets loaded.
const pageLocale: Locale | undefined = browser
  ? document.documentElement.lang === "sv"
    ? "sv"
    : "en"
  : undefined;

const catalogUrls: Record<Locale, string> = { en: sourceUrl, sv: swedishUrl };

/** Where the page's catalog is, for the root layout to preload. */
export const catalogUrl = () => catalogUrls[preferredLocale()];

/** Load the page's catalog. Nothing can be translated in a browser before this. */
export async function loadCatalog() {
  // A phone changing networks fails the preload, and the first request with it.
  const response = await fetch(catalogUrl()).catch(() => fetch(catalogUrl()));
  if (!response.ok) throw new Error(`Catalog: HTTP ${response.status}`);
  catalogs[preferredLocale()] = await response.json();
}

export const preferredLocale = (): Locale => {
  if (pageLocale) return pageLocale;
  try {
    return getContext<(() => Locale) | undefined>(localeContext)?.() ?? "en";
  } catch {
    // Pure helpers and tests can run outside a Svelte component.
    return "en";
  }
};

/** Translate into the given locale, for code that runs outside a component. */
export function translate(
  locale: Locale,
  key: TranslationKey,
  values: Record<string, string | number> = {},
) {
  let value = catalogs[locale]![key];
  for (const [name, replacement] of Object.entries(values)) {
    // From a function, because "$&" and the like mean something in a plain replacement.
    value = value.replaceAll(`{${name}}`, () => String(replacement));
  }
  return value;
}

export function t(
  key: TranslationKey,
  values: Record<string, string | number> = {},
) {
  return translate(preferredLocale(), key, values);
}

/**
 * The message for a failed request: say so when the server did not answer in
 * time, and otherwise use the caller's message for that action.
 */
export function requestErrorMessage(error: unknown, fallback: TranslationKey) {
  return isRequestTimeout(error) ? t("error_timeout") : t(fallback);
}
