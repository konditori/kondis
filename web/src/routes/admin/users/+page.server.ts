import { Role } from "@kondis/sdk/effect";
import { apiUrl } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

// The list endpoint returns user rows as stored, so pick the fields this page shows.
type UserRow = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  role: Role;
  avatar_path: string | null;
  created_at: string;
};

export type AdminUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  avatarUrl: string | null;
  createdAt: string;
};

export const load: PageServerLoad = async ({ locals, parent }) => {
  // Wait for the admin layout to turn away anyone who isn't an admin.
  await parent();
  const response = await locals.kondisFetch(apiUrl("api/v1/users"));
  if (!response.ok) return { users: null };
  const rows = (await response.json()) as UserRow[];
  const users: AdminUser[] = rows.map((row) => ({
    id: row.id,
    email: row.email,
    firstName: row.first_name,
    lastName: row.last_name,
    role: row.role,
    avatarUrl: row.avatar_path ? `/api/v1/users/${row.id}/avatar` : null,
    createdAt: row.created_at,
  }));
  return { users };
};
