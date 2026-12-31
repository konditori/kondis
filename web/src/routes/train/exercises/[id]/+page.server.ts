import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import { loadBar, loadExercise } from "#lib/server/strength.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  const [detail, bar] = await Promise.all([
    loadExercise(params.id, requestOptions),
    loadBar(requestOptions),
  ]);
  return { detail, bar };
};
