import {
  strengthControllerGetActive,
  strengthControllerListWorkouts,
  strengthControllerListRoutines,
} from "@kondis/sdk/effect";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  const options = getServerSdkRequestOptions(locals.kondisFetch);
  const [active, history, routines] = await Promise.all([
    runRequest(strengthControllerGetActive(options)),
    runRequest(strengthControllerListWorkouts({ limit: 20 }, options)),
    runRequest(strengthControllerListRoutines(options)),
  ]);
  return { active: active.active, workouts: history.workouts, routines };
};
