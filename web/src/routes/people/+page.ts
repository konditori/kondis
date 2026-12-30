import { firstAnswer } from "#lib/first-answer.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async (event) => ({
  first: await firstAnswer(event, "people?query="),
});
