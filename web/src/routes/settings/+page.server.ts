import { fail } from "@sveltejs/kit";
import { apiUrl } from "#lib/server/api.ts";
import { parseUnitSystem, UNIT_SYSTEM_COOKIE } from "#lib/units.ts";
import type { Actions } from "./$types";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export const actions = {
  default: async ({ cookies, locals, request, url }) => {
    const formData = await request.formData();
    const unitSystem = parseUnitSystem(formData.get("unitSystem"));
    if (!unitSystem) {
      return fail(400, { error: "units_choose" as const });
    }

    // Saved to the account, so the app and every browser use the same units.
    const response = await locals.kondisFetch(apiUrl("api/v1/users/me"), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unitSystem }),
    });
    if (!response.ok) {
      return fail(response.status, { error: "could_not_save_units" as const });
    }

    cookies.set(UNIT_SYSTEM_COOKIE, unitSystem, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: url.protocol === "https:",
      maxAge: ONE_YEAR_SECONDS,
    });

    return { saved: true };
  },
} satisfies Actions;
