import { strengthControllerListBests } from "@kondis/sdk/effect";
import { redirect } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

/* Opens the most trained lift, the first the API lists. */
export const load: PageServerLoad = async ({ locals }) => {
  const lifts = await runRequest(
    strengthControllerListBests(getServerSdkRequestOptions(locals.kondisFetch)),
  ).catch(() => null);
  const first = lifts?.find((lift) => lift.heaviest !== null);
  if (first) redirect(307, `/best-efforts/strength/${first.exercise.id}`);
  return { unavailable: lifts === null };
};
