import { strengthControllerListExercises } from "@kondis/sdk/effect";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => ({
  exercises: await runRequest(
    strengthControllerListExercises(
      {},
      getServerSdkRequestOptions(locals.kondisFetch),
    ),
  ),
});
