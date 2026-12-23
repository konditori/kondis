import type { UnitSystem, UserRole } from 'src/enum';

export type AuthenticatedUser = {
  id: string;
  role: UserRole;
  email: string;
  firstName: string;
  lastName: string;
  avatarPath: string | null;
  unitSystem: UnitSystem;
};

// The columns of `user` behind an AuthenticatedUser, for the queries that look up a session or credential.
export const AUTHENTICATED_USER_COLUMNS = [
  'user.id',
  'user.email',
  'user.role',
  'user.first_name',
  'user.last_name',
  'user.avatar_path',
  'user.unit_system',
] as const;

export const toAuthenticatedUser = (row: {
  id: string;
  email: string;
  role: UserRole;
  first_name: string;
  last_name: string;
  avatar_path: string | null;
  unit_system: UnitSystem;
}): AuthenticatedUser => ({
  id: row.id,
  email: row.email,
  role: row.role,
  firstName: row.first_name,
  lastName: row.last_name,
  avatarPath: row.avatar_path,
  unitSystem: row.unit_system,
});

export type AccessTokenHeaders = {
  authorization?: string;
  cookie?: string;
  kondisAuthorization?: string;
};

export const getAccessToken = (headers: AccessTokenHeaders): string | undefined => {
  const kondisHeaderToken = headers.kondisAuthorization?.startsWith('Bearer ')
    ? headers.kondisAuthorization.slice(7)
    : undefined;
  const bearerToken = headers.authorization?.startsWith('Bearer ') ? headers.authorization.slice(7) : undefined;
  const cookieToken = headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('kondis_session='))
    ?.slice('kondis_session='.length);
  return kondisHeaderToken ?? bearerToken ?? cookieToken;
};
