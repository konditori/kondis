import {
  ACCOUNT_DEPENDENCY,
  isPublicPage,
  loginAddress,
} from "#lib/account.ts";
import { runRequest } from "#lib/effect.ts";
import {
  DEFAULT_UNIT_SYSTEM,
  parseUnitSystem,
  UNIT_SYSTEM_COOKIE,
} from "#lib/units.ts";
import { Role } from "@kondis/sdk/effect";
import {
  activityControllerListTypes,
  type ActivityTypeSettingsOutput,
} from "#lib/api.ts";
import {
  activityEventsUrl,
  apiUrl,
  getServerSdkRequestOptions,
} from "#lib/server/api.ts";
import { parseTimeZone, TIME_ZONE_COOKIE } from "#lib/first-answers.ts";
import type { LayoutServerLoad } from "./$types";
import { redirect } from "@sveltejs/kit";

export const load: LayoutServerLoad = async ({
  cookies,
  depends,
  locals,
  platform,
  request,
  untrack,
  url: address,
}) => {
  // The app's pages all get the same answer, so the next page does not wait for it again. +layout.svelte checks the
  // session while the next page loads instead, and loads this again when the account changed.
  depends(ACCOUNT_DEPENDENCY);
  const url = address && untrack(() => new URL(address));
  /** Reading the address makes the next navigation load this again. */
  const loadAgain = () => void address?.pathname;
  let user:
    | {
        id: string;
        email: string;
        firstName: string;
        lastName: string;
        role: Role;
        avatarUrl: string | null;
        unitSystem?: string;
      }
    | undefined;
  // Shared token links are intentionally standalone/public.
  const publicLiveView = url?.pathname.startsWith("/live/") ?? false;
  const publicAuthPage =
    url !== undefined && isPublicPage(url.pathname) && !publicLiveView;
  // There is no account here for the next page to use.
  if (publicAuthPage || publicLiveView) loadAgain();
  const demoMode = platform?.env?.KONDIS_DEMO_MODE === "true";
  if (demoMode && publicAuthPage) {
    throw redirect(303, "/");
  }
  // Handled right here. The account is awaited first, and a request that fails meanwhile would stop the whole server.
  const activityTypesPromise = runRequest(
    activityControllerListTypes(getServerSdkRequestOptions(locals.kondisFetch)),
  ).catch(() => undefined);
  if (url && !publicAuthPage && !publicLiveView) {
    const me = await locals.kondisFetch(apiUrl("api/v1/auth/me"));
    if (!me.ok) {
      const setup = await locals.kondisFetch(apiUrl("api/v1/auth/setup"));
      if (setup.ok && (await setup.json()).setupRequired)
        throw redirect(303, "/setup");
      throw redirect(303, loginAddress(url));
    }
    user = (await me.json()) as typeof user;
  }
  // Activity pages already surface API availability; keep settings usable.
  const activityTypes = (await activityTypesPromise) as
    ActivityTypeSettingsOutput[] | undefined;
  if (!activityTypes) loadAgain();
  const result = {
    locale: locals.locale ?? "en",
    user,
    authenticated: !url || (!publicAuthPage && !publicLiveView),
    // The account's units win, so every device agrees; the cookie covers pages with no one signed in.
    timeZone: parseTimeZone(cookies.get(TIME_ZONE_COOKIE)),
    unitSystem:
      parseUnitSystem(user?.unitSystem) ??
      parseUnitSystem(cookies.get(UNIT_SYSTEM_COOKIE)) ??
      DEFAULT_UNIT_SYSTEM,
    activityTypes: activityTypes ?? [],
  };
  if (!url) {
    return result as typeof result & { eventsUrl: string };
  }
  return {
    ...result,
    eventsUrl: activityEventsUrl(
      url,
      request.headers.get("x-forwarded-proto"),
      request.headers.get("cf-visitor"),
      demoMode,
      Boolean(platform?.env?.KONDIS_API),
    ),
  };
};
