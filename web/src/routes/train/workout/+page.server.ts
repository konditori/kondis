import {
  strengthControllerGetActive,
  strengthControllerGetPreferences,
  strengthControllerListExercises,
} from "@kondis/sdk/effect";
import { redirect } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  const options = getServerSdkRequestOptions(locals.kondisFetch);
  const [active, exercises, preferences] = await Promise.all([
    runRequest(strengthControllerGetActive(options)),
    runRequest(strengthControllerListExercises({}, options)),
    runRequest(strengthControllerGetPreferences(options)),
  ]);
  if (!active.active) redirect(303, "/train");
  return { doc: active.active, exercises, preferences };
};
