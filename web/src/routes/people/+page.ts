import { firstAnswers, opensDocument } from "#lib/first-answers.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async (event) => {
  if (!opensDocument()) return { first: null };
  const { user } = await event.parent();
  const [first] = user ? await firstAnswers(event, ["people?query="]) : [null];
  return { first };
};
