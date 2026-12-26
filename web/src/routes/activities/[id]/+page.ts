import { unpackActivity } from "#lib/activity-wire.ts";
import type { PageLoad } from "./$types";

/** Reads back the activity that the server load sends as one string. */
export const load: PageLoad = ({ data }) => {
  if (data.activityJson === undefined) return data;
  const { activityJson, ...rest } = data;
  return { ...rest, activity: unpackActivity(activityJson) };
};
