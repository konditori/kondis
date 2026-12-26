import { unpackHistory } from "#lib/effort-wire.ts";
import type { PageLoad } from "./$types";

/** Reads back the history that the server load sends as one string. */
export const load: PageLoad = ({ data }) => {
  const { historyJson, ...rest } = data;
  if (historyJson === undefined) return rest;
  return { ...rest, history: unpackHistory(historyJson), unavailable: false };
};
