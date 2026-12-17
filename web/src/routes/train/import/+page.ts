import { redirect } from "@sveltejs/kit";

// The StrengthLog import is in Settings.
export const load = () => redirect(308, "/settings/import/strengthlog");
