import { MARK, pack, unpack, type Packed } from "#lib/activity-wire.ts";
import type { BestEffortHistory } from "#lib/types.ts";

type Effort = BestEffortHistory["efforts"][number];

type PackedEffort = Omit<Effort, "activityId" | "startedAt" | "elapsedTime"> & {
  startedAt: number;
  elapsedTime?: number;
};

type PackedHistory = Omit<BestEffortHistory, "efforts"> & {
  efforts: Packed;
  /** The activity ids after one another without their dashes, or null when the efforts are as they were. */
  ids: string | null;
};

const ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;
const ID_LENGTH = 32;

const isIsoTime = (text: string) => {
  const time = new Date(text);
  return !Number.isNaN(time.getTime()) && time.toISOString() === text;
};

/**
 * A best-effort history as one string for its page. It has a row for every activity that ranks, so it
 * goes as columns, with the ids, the dates and the times in the shortest form that comes back exactly
 * the same. A history with a row that does not fit that is sent as it is.
 */
export function packHistory(history: BestEffortHistory): string {
  const { efforts, ...rest } = history;
  let packed: PackedHistory = { ...rest, efforts, ids: null };
  if (
    efforts.every(
      ({ activityId, startedAt }) =>
        ID.test(activityId) && isIsoTime(startedAt),
    )
  ) {
    // Ranked by duration, the value is the elapsed time.
    const sameTime = efforts.every(
      ({ elapsedTime, value }) => elapsedTime === value,
    );
    packed = {
      ...rest,
      efforts: pack(
        efforts.map(({ activityId: _, startedAt, elapsedTime, ...effort }) => ({
          ...effort,
          startedAt: Date.parse(startedAt),
          ...(!sameTime && { elapsedTime }),
        })),
      ),
      ids: efforts
        .map(({ activityId }) => activityId.replaceAll("-", ""))
        .join(""),
    };
  }
  return MARK + JSON.stringify(packed);
}

export function unpackHistory(packed: string): BestEffortHistory {
  const { ids, ...history } = JSON.parse(
    packed.slice(MARK.length),
  ) as PackedHistory;
  const rows = unpack(history.efforts);
  if (ids === null) return { ...history, efforts: rows as Effort[] };

  const efforts = (rows as PackedEffort[]).map((effort, index): Effort => {
    const id = ids.slice(index * ID_LENGTH, (index + 1) * ID_LENGTH);
    return {
      ...effort,
      activityId: `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`,
      startedAt: new Date(effort.startedAt).toISOString(),
      elapsedTime: "elapsedTime" in effort ? effort.elapsedTime! : effort.value,
    };
  });
  return { ...history, efforts };
}
