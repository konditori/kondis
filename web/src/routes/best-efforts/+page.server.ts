import {
  activityControllerListBestEffortRecords,
  strengthControllerListBests,
} from "@kondis/sdk/effect";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import { loadBar } from "#lib/server/strength.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  // A failed request hides its section and keeps the rest of the page.
  const [records, lifts, bar] = await Promise.all([
    runRequest(activityControllerListBestEffortRecords(requestOptions)).catch(
      () => null,
    ),
    runRequest(strengthControllerListBests(requestOptions)).catch(() => []),
    loadBar(requestOptions),
  ]);

  return {
    efforts: records?.efforts ?? [],
    lifts: lifts.filter((lift) => lift.heaviest !== null),
    bar,
    unavailable: records === null && lifts.length === 0,
  };
};
