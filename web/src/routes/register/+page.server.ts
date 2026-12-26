import { fetchResponse, runRequest } from "#lib/effect.ts";
import { fail, redirect } from "@sveltejs/kit";
import { translate } from "#lib/i18n.ts";
import { apiUrl } from "#lib/server/api.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  const response = await locals.kondisFetch(apiUrl("api/v1/auth/setup"));
  if (!response.ok || !(await response.json()).registrationEnabled)
    throw redirect(303, "/login");
  return {};
};

export const actions: Actions = {
  register: async ({ request, cookies, fetch, locals, url }) => {
    const form = await request.formData();
    const firstName = String(form.get("firstName") ?? "");
    const lastName = String(form.get("lastName") ?? "");
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    const confirmPassword = String(form.get("confirmPassword") ?? "");
    const values = { firstName, lastName, email };

    if (password !== confirmPassword)
      return fail(400, {
        ...values,
        error: translate(locals.locale, "passwords_do_not_match"),
      });

    const response = await runRequest(
      fetchResponse(fetch, "/api/v1/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName, lastName, email, password }),
      }),
    );
    if (!response.ok)
      return fail(400, {
        ...values,
        error: translate(
          locals.locale,
          response.status === 400
            ? "admin_add_user_invalid"
            : response.status === 409
              ? "admin_add_user_email_taken"
              : response.status === 429
                ? "too_many_attempts"
                : "error_generic",
        ),
      });

    const result = await response.json();
    cookies.set("kondis_session", result.accessToken, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: url.protocol === "https:",
      maxAge: 60 * 60 * 24 * 30,
    });
    throw redirect(303, "/");
  },
};
