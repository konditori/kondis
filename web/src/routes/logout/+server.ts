import { redirect } from "@sveltejs/kit";
import { apiUrl } from "#lib/server/api.ts";
import type { RequestHandler } from "./$types";

const logout: RequestHandler = async ({ cookies, locals, platform, url }) => {
  if (platform?.env?.KONDIS_DEMO_MODE === "true") {
    throw redirect(303, "/");
  }
  await locals
    .kondisFetch(apiUrl("api/v1/auth/logout"), {
      method: "POST",
      signal: AbortSignal.timeout(2_000),
    })
    .catch(() => undefined);
  // Browsers ignore a Secure cookie sent over plain HTTP, also one that deletes.
  cookies.delete("kondis_session", {
    path: "/",
    secure: url.protocol === "https:",
  });
  throw redirect(303, "/login");
};

export const POST = logout;
