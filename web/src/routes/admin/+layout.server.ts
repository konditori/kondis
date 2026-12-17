import { redirect } from "@sveltejs/kit";
import { Role } from "@kondis/sdk/effect";
import type { LayoutServerLoad } from "./$types";

// Every admin page sits under this layout, so the check happens once here.
export const load: LayoutServerLoad = async ({ parent }) => {
  const { user } = await parent();
  if (user?.role !== Role.Admin) throw redirect(303, "/");
  return {};
};
