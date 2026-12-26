import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

/** Live recordings used to have this address, and links to them may be saved. */
export const load: PageServerLoad = ({ params }) =>
  redirect(308, `/activities/${params.id}`);
