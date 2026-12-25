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
import type { LayoutServerLoad } from "./$types";
import { redirect } from "@sveltejs/kit";

export const load: LayoutServerLoad = async ({
  cookies,
  locals,
  platform,
  request,
  url,
}) => {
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
    url?.pathname === "/login" ||
    url?.pathname === "/setup" ||
    url?.pathname.startsWith("/setup/") ||
    url?.pathname === "/register";
  const demoMode = platform?.env?.KONDIS_DEMO_MODE === "true";
  if (demoMode && publicAuthPage) {
    throw redirect(303, "/");
  }
  const activityTypesPromise = runRequest(
    activityControllerListTypes(getServerSdkRequestOptions(locals.kondisFetch)),
  );
  if (url && !publicAuthPage && !publicLiveView) {
    const me = await locals.kondisFetch(apiUrl("api/v1/auth/me"));
    if (!me.ok) {
      const setup = await locals.kondisFetch(apiUrl("api/v1/auth/setup"));
      if (setup.ok && (await setup.json()).setupRequired)
        throw redirect(303, "/setup");
      const returnTo = url.pathname.startsWith("/settings/connections")
        ? `?returnTo=${encodeURIComponent(url.pathname + url.search)}`
        : "";
      throw redirect(303, `/login${returnTo}`);
    }
    user = (await me.json()) as typeof user;
  }
  let activityTypes: ActivityTypeSettingsOutput[] = [];
  try {
    const response = await activityTypesPromise;
    activityTypes = response as ActivityTypeSettingsOutput[];
  } catch {
    // Activity pages already surface API availability; keep settings usable.
  }
  const result = {
    locale: locals.locale ?? "en",
    user,
    authenticated: !url || (!publicAuthPage && !publicLiveView),
    // The account's units win, so every device agrees; the cookie covers pages with no one signed in.
    unitSystem:
      parseUnitSystem(user?.unitSystem) ??
      parseUnitSystem(cookies.get(UNIT_SYSTEM_COOKIE)) ??
      DEFAULT_UNIT_SYSTEM,
    activityTypes,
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
