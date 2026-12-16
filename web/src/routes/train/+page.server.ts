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
  // Past workouts are on the You page; Train only needs the latest one to repeat it.
  const [active, latest, routines] = await Promise.all([
    runRequest(strengthControllerGetActive(options)),
    runRequest(strengthControllerListWorkouts({ limit: 1 }, options)),
    runRequest(strengthControllerListRoutines(options)),
  ]);
  return {
    active: active.active,
    lastWorkout: latest.workouts[0] ?? null,
    routines,
  };
};
