import {
  strengthControllerGetExercise,
  strengthControllerGetPreferences,
  strengthControllerListBests,
} from "@kondis/sdk/effect";
import { error } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  const [detail, lifts, preferences] = await Promise.all([
    runRequest(
      strengthControllerGetExercise({ id: params.exercise }, requestOptions),
    ).catch((cause: { status?: number }) => {
      if (cause.status === 404 || cause.status === 400) error(404);
      error(503);
    }),
    // The lift picker and the plate drawing are extras: the page still works without them.
    runRequest(strengthControllerListBests(requestOptions)).catch(() => []),
    runRequest(strengthControllerGetPreferences(requestOptions)).catch(
      () => null,
    ),
  ]);
  return {
    detail,
    lifts: lifts
      .filter((lift) => lift.heaviest !== null)
      .map(({ exercise }) => ({ id: exercise.id, name: exercise.name })),
    bar: preferences && {
      barKg: preferences.barKg,
      collarKg: preferences.collarKg,
      plates: preferences.plates,
    },
  };
};
