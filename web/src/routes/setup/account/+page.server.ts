import { fetchResponse, runRequest } from "#lib/effect.ts";
import { fail, redirect } from "@sveltejs/kit";
import { translate } from "#lib/i18n.ts";
import { apiUrl } from "#lib/server/api.ts";
import type { Actions, PageServerLoad } from "./$types";

const SETUP_TICKET_COOKIE = "kondis_setup_ticket";

export const load: PageServerLoad = async ({ cookies, locals, url }) => {
  const response = await locals.kondisFetch(apiUrl("api/v1/auth/setup"), {
    cache: "no-store",
  });
  // This also runs after a failed submit. Only a clear no may take the form away.
  if (response.ok && !(await response.json()).setupRequired)
    throw redirect(303, "/login");
  const setupTicket = cookies.get(SETUP_TICKET_COOKIE);
  if (!setupTicket) throw redirect(303, "/setup?expired");
  const validation = await locals.kondisFetch(
    apiUrl("api/v1/auth/setup/validate"),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ setupTicket }),
      cache: "no-store",
    },
  );
  if (validation.status === 401) {
    cookies.delete(SETUP_TICKET_COOKIE, {
      path: "/",
      secure: url.protocol === "https:",
    });
    throw redirect(303, "/setup?expired");
  }
  return {};
};

export const actions: Actions = {
  setup: async ({ request, cookies, fetch, locals, url }) => {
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

    const setupTicket = cookies.get(SETUP_TICKET_COOKIE);
    const response = await runRequest(
      fetchResponse(fetch, "/api/v1/auth/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          firstName,
          lastName,
          email,
          password,
          setupTicket,
        }),
      }),
    );
    // Without a ticket, the server only says that the request is invalid.
    if (!response.ok && setupTicket && ![401, 409].includes(response.status))
      return fail(400, {
        ...values,
        error: translate(
          locals.locale,
          response.status === 400 ? "admin_add_user_invalid" : "error_generic",
        ),
      });
    if (!response.ok) {
      cookies.delete(SETUP_TICKET_COOKIE, {
        path: "/",
        secure: url.protocol === "https:",
      });
      return fail(400, {
        ...values,
        error: "Your verification expired. Enter the setup token again.",
      });
    }
    const result = await response.json();
    cookies.delete(SETUP_TICKET_COOKIE, {
      path: "/",
      secure: url.protocol === "https:",
    });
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
