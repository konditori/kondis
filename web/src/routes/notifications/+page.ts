import { firstAnswer } from "#lib/first-answer.ts";
import type { PageLoad } from "./$types";

/** Only reads the list. The page marks the notifications as read once it is open. */
export const load: PageLoad = async (event) => ({
  first: await firstAnswer(event, "notifications?limit=50"),
});
