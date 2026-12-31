import { fetchResponse, runRequest } from "#lib/effect.ts";
import { fail, redirect } from "@sveltejs/kit";
import { translate } from "#lib/i18n.ts";
import { apiUrl } from "#lib/server/api.ts";
import { setSessionCookie } from "#lib/server/session.ts";
import type { Actions, PageServerLoad } from "./$types";

const connectionReturnTo = (
  value: FormDataEntryValue | string | null,
): string | undefined =>
  typeof value === "string" &&
  value.startsWith("/settings/connections") &&
  !value.includes("\\")
    ? value
    : undefined;

export const load: PageServerLoad = async ({ locals, url }) => {
  const response = await locals.kondisFetch(apiUrl("api/v1/auth/setup"));
  const status = response.ok
    ? await response.json()
    : { setupRequired: false, registrationEnabled: false };
  if (status.setupRequired) throw redirect(303, "/setup");
  return {
    registrationEnabled: status.registrationEnabled,
    returnTo: connectionReturnTo(url.searchParams.get("returnTo")),
  };
};
export const actions: Actions = {
  login: async ({ request, cookies, fetch, locals, url }) => {
    const form = await request.formData();
    const response = await runRequest(
      fetchResponse(fetch, "/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: form.get("email"),
          password: form.get("password"),
        }),
      }),
    );
    if (!response.ok)
      return fail(400, {
        error: translate(
          locals.locale,
          response.status === 400 || response.status === 401
            ? "login_invalid"
            : response.status === 429
              ? "too_many_attempts"
              : "error_generic",
        ),
      });
    const result = await response.json();
    setSessionCookie(cookies, url, result.accessToken);
    throw redirect(303, connectionReturnTo(form.get("returnTo")) ?? "/");
  },
};
