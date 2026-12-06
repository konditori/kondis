import {
  strengthControllerListExercises,
  strengthControllerListRoutines,
} from "@kondis/sdk/effect";
import { error } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  const options = getServerSdkRequestOptions(locals.kondisFetch);
  const [exercises, routines] = await Promise.all([
    runRequest(strengthControllerListExercises({}, options)),
    params.id === "new"
      ? []
      : runRequest(strengthControllerListRoutines(options)),
  ]);
  const routine = routines.find(({ id }) => id === params.id) ?? null;
  if (!routine && params.id !== "new") error(404);
  return { exercises, routine };
};
