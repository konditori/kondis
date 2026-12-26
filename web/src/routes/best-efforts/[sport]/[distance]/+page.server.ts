import { runRequest } from "#lib/effect.ts";
import { error, redirect } from "@sveltejs/kit";
import {
  activityControllerListBestEfforts,
  type BestEffortSportInput,
  type BestEffortType,
} from "#lib/api.ts";
import { packHistory } from "#lib/effort-wire.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { BestEffortHistory } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

const notLoaded = { history: null, unavailable: true };

export const load: PageServerLoad = async ({ depends, locals, params }) => {
  depends("kondis:best-efforts");
  if (params.sport !== "run" && params.sport !== "ride")
    error(404, "Best effort sport not found");

  let history: BestEffortHistory;
  try {
    history = (await runRequest(
      activityControllerListBestEfforts(
        {
          sport: params.sport as BestEffortSportInput,
          $type: params.distance as BestEffortType,
        },
        getServerSdkRequestOptions(locals.kondisFetch),
      ),
    )) as unknown as BestEffortHistory;
  } catch (requestError) {
    if ((requestError as { status?: number }).status === 400)
      error(404, "Best effort not found");
    return notLoaded;
  }

  const firstAvailable = history.options[0];
  if (
    history.efforts.length === 0 &&
    firstAvailable &&
    !history.options.some(({ type }) => type === history.type)
  ) {
    redirect(307, `/best-efforts/${history.sport}/${firstAvailable.type}`);
  }
  // A tab from before the history was packed does not read it, and says that it could not be loaded.
  return { ...notLoaded, historyJson: packHistory(history) };
};
