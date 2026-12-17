import { redirect } from "@sveltejs/kit";

// Takeout imports moved to Settings.
export const load = () => redirect(308, "/settings/import/strava");
