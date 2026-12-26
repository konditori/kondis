import { firstProfile, opensDocument } from "#lib/first-answers.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async (event) => {
  if (!opensDocument()) return { first: null };
  const { user, timeZone } = await event.parent();
  return {
    first: user ? await firstProfile(event, event.params.id, timeZone) : null,
  };
};
