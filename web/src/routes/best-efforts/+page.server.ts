import {
  strengthControllerGetPreferences,
  strengthControllerListBests,
} from "@kondis/sdk/effect";
import { runRequest } from "#lib/effect.ts";
import {
  activityControllerListBestEfforts,
  type BestEffortSportInput,
  type BestEffortType,
} from "#lib/api.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { BestEffortHistory } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => {
  const requestOptions = getServerSdkRequestOptions(locals.kondisFetch);
  const [run, ride] = await Promise.all(
    [
      ["run", "5k"],
      ["ride", "10k"],
    ].map(async ([sport, type]) => {
      try {
        return (await runRequest(
          activityControllerListBestEfforts(
            {
              sport: sport as BestEffortSportInput,
              $type: type as BestEffortType,
            },
            requestOptions,
          ),
        )) as unknown as BestEffortHistory;
      } catch {
        return null;
      }
    }),
  );

  const histories = [run, ride].filter(
    (history): history is BestEffortHistory => history !== null,
  );
  const efforts = await Promise.all(
    histories.flatMap((history) =>
      history.options.map(async (option) => {
        let detail = history.type === option.type ? history : null;
        if (!detail) {
          try {
            detail = (await runRequest(
              activityControllerListBestEfforts(
                {
                  sport: history.sport as BestEffortSportInput,
                  $type: option.type as BestEffortType,
                },
                requestOptions,
              ),
            )) as unknown as BestEffortHistory;
          } catch {
            // Keep the effort visible even if an individual history is unavailable.
          }
        }
        const best = detail?.efforts.toSorted(
          (left, right) => left.overallRank - right.overallRank,
        )[0];
        return {
          sport: history.sport,
          type: option.type,
          valueKind: option.valueKind,
          best: best ? { value: best.value, startedAt: best.startedAt } : null,
        };
      }),
    ),
  );

  // Strength is optional here: a failed request hides the section and keeps the rest of the page.
  const [lifts, strengthPreferences] = await Promise.all([
    runRequest(strengthControllerListBests(requestOptions)).catch(() => []),
    runRequest(strengthControllerGetPreferences(requestOptions)).catch(
      () => null,
    ),
  ]);

  return {
    efforts,
    lifts: lifts.filter((lift) => lift.heaviest !== null),
    bar: strengthPreferences && {
      barKg: strengthPreferences.barKg,
      collarKg: strengthPreferences.collarKg,
      plates: strengthPreferences.plates,
    },
    unavailable: histories.length === 0 && lifts.length === 0,
  };
};
