import {
  strengthControllerGetExercise,
  strengthControllerGetPreferences,
} from "@kondis/sdk/effect";
import { error } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  const [detail, preferences] = await Promise.all([
    runRequest(
      strengthControllerGetExercise({ id: params.id }, requestOptions),
    ).catch((cause: { status?: number }) => {
      if (cause.status === 404 || cause.status === 400) error(404);
      error(503);
    }),
    // Only the plate drawing needs the bar, so the page loads without it.
    runRequest(strengthControllerGetPreferences(requestOptions)).catch(
      () => null,
    ),
  ]);
  return {
    detail,
    bar: preferences && {
      barKg: preferences.barKg,
      collarKg: preferences.collarKg,
      plates: preferences.plates,
    },
  };
};
