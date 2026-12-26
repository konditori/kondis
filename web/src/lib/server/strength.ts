import {
  strengthControllerGetExercise,
  strengthControllerGetPreferences,
} from "@kondis/sdk/effect";
import { error } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import type { getServerSdkRequestOptions } from "./api.ts";

type RequestOptions = ReturnType<typeof getServerSdkRequestOptions>;

/** The lifter's bar and plates. Only the plate drawing needs them, so a page still loads without them. */
export const loadBar = (requestOptions: RequestOptions) =>
  runRequest(strengthControllerGetPreferences(requestOptions)).then(
    ({ barKg, collarKg, plates }) => ({ barKg, collarKg, plates }),
    () => null,
  );

/** An exercise with the lifter's progress on it, or the error page. */
export const loadExercise = (id: string, requestOptions: RequestOptions) =>
  runRequest(strengthControllerGetExercise({ id }, requestOptions)).catch(
    (cause: { status?: number }) =>
      error(cause.status === 404 || cause.status === 400 ? 404 : 503),
  );
