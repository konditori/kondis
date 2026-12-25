import type { ActivityDetail } from "#lib/types.ts";
import type { PageLoad } from "./$types";

/** Reads back the activity that the server load sends as one string. */
export const load: PageLoad = ({ data }) => {
  if (data.activityJson === undefined) return data;
  const { activityJson, ...rest } = data;
  return { ...rest, activity: JSON.parse(activityJson) as ActivityDetail };
};
