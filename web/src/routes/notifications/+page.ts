import { firstAnswers, opensDocument } from "#lib/first-answers.ts";
import type { PageLoad } from "./$types";

/** Only reads the list. The page marks the notifications as read once it is open. */
export const load: PageLoad = async (event) => {
  if (!opensDocument()) return { first: null };
  const { user } = await event.parent();
  const [first] = user
    ? await firstAnswers(event, ["notifications?limit=50"])
    : [null];
  return { first };
};
