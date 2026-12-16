import { browser } from "$app/env";
import { getContext } from "svelte";
import { localeContext, type Locale } from "#lib/locale.ts";
import { isRequestTimeout } from "#lib/request-timeout.ts";
import source from "../../../i18n/en.json";
import swedish from "../../../i18n/sv.json";

export type TranslationKey = keyof typeof source;
type Catalog = typeof source;

const catalogs: Record<string, Catalog> = { en: source, sv: swedish };

export const preferredLocale = (): Locale => {
  if (browser) return document.documentElement.lang === "sv" ? "sv" : "en";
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
  let value = (catalogs[locale] ?? source)[key];
  for (const [name, replacement] of Object.entries(values)) {
    value = value.replaceAll(`{${name}}`, String(replacement));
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
