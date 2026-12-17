import { redirect } from "@sveltejs/kit";

// The StrengthLog import moved to Settings.
export const load = () => redirect(308, "/settings/import/strengthlog");
