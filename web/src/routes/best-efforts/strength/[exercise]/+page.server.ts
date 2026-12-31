import { strengthControllerListBests } from "@kondis/sdk/effect";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import { loadBar, loadExercise } from "#lib/server/strength.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  const [detail, lifts, bar] = await Promise.all([
    loadExercise(params.exercise, requestOptions),
    // The lift picker is an extra: the page still works without it.
    runRequest(strengthControllerListBests(requestOptions)).catch(() => []),
    loadBar(requestOptions),
  ]);
  return {
    detail,
    lifts: lifts
      .filter((lift) => lift.heaviest !== null)
      .map(({ exercise }) => ({ id: exercise.id, name: exercise.name })),
    bar,
  };
};
