import { redirect } from "@sveltejs/kit";

// The import moved next to the Strava takeout on the upload page.
export const load = () => redirect(308, "/upload/strengthlog");
