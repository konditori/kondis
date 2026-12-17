import { redirect } from "@sveltejs/kit";

// The upload page now holds the activity file upload itself.
export const load = () => redirect(308, "/upload");
