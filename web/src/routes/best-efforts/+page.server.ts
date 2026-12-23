import {
  activityControllerListBestEffortRecords,
  strengthControllerGetPreferences,
  strengthControllerListBests,
} from "@kondis/sdk/effect";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  // A failed request hides its section and keeps the rest of the page.
  const [records, lifts, strengthPreferences] = await Promise.all([
    runRequest(activityControllerListBestEffortRecords(requestOptions)).catch(
      () => null,
    ),
    runRequest(strengthControllerListBests(requestOptions)).catch(() => []),
    runRequest(strengthControllerGetPreferences(requestOptions)).catch(
      () => null,
    ),
  ]);

  return {
    efforts: records?.efforts ?? [],
    lifts: lifts.filter((lift) => lift.heaviest !== null),
    bar: strengthPreferences && {
      barKg: strengthPreferences.barKg,
      collarKg: strengthPreferences.collarKg,
      plates: strengthPreferences.plates,
    },
    unavailable: records === null && lifts.length === 0,
  };
};
