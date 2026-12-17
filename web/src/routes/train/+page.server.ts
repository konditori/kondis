import { strengthControllerGetActive } from "@kondis/sdk/effect";
import { redirect } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

// Workouts start from Record in the navigation. An old link to /train opens
// the workout in progress, or the feed.
export const load: PageServerLoad = async ({ locals }) => {
  const { active } = await runRequest(
    strengthControllerGetActive(getServerSdkRequestOptions(locals.kondisFetch)),
  );
  redirect(303, active ? "/train/workout" : "/");
};
