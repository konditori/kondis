import { apiUrl } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, parent }) => {
  // Wait for the admin layout to turn away anyone who isn't an admin.
  await parent();
  // Sign-ups come from server config, so this page reports them and can't change them.
  let registrationEnabled: boolean | null = null;
  const response = await locals.kondisFetch(apiUrl("api/v1/auth/setup"));
  if (response.ok) {
    const status = (await response.json()) as { registrationEnabled?: unknown };
    if (typeof status.registrationEnabled === "boolean")
      registrationEnabled = status.registrationEnabled;
  }
  return { registrationEnabled };
};
