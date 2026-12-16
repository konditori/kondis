import { redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

// Your own profile lives at /you.
export const load: PageServerLoad = async ({ params, parent }) => {
  const { user } = await parent();
  if (user?.id === params.id) throw redirect(307, "/you");
};
