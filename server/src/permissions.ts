/**
The permissions an API key or OAuth token can hold, grouped the way the connections page shows them. Each resource
offers up to three levels, and each level is one scope string. A level never implies another: a key can import files
or post live points without reading anything back.

Scope strings are part of the public OAuth contract, so rename one only with a migration and a deprecation period.
*/
export const PERMISSION_GROUPS = [
  {
    id: 'account',
    resources: [
      { id: 'profile', levels: { read: 'profile:read', edit: 'profile:write' } },
      // Takeouts of your data and, for admins, server exports. Edit starts and deletes them.
      { id: 'exports', levels: { read: 'exports:read', edit: 'exports:write' } },
    ],
  },
  {
    id: 'activities',
    resources: [
      {
        id: 'activities',
        levels: { read: 'activities:read', edit: 'activities:write', delete: 'activities:delete' },
      },
      { id: 'location', levels: { read: 'location:read' } },
      { id: 'records', levels: { read: 'records:read' } },
      { id: 'photos', levels: { read: 'photos:read', edit: 'photos:write' } },
      { id: 'imports', levels: { edit: 'activities:import' } },
    ],
  },
  {
    id: 'strength',
    resources: [
      { id: 'workouts', levels: { read: 'workouts:read', edit: 'workouts:write' } },
      { id: 'routines', levels: { read: 'routines:read', edit: 'routines:write' } },
      { id: 'exercises', levels: { read: 'exercises:read', edit: 'exercises:write' } },
    ],
  },
  {
    id: 'live',
    resources: [{ id: 'live', levels: { read: 'live:read', edit: 'live:write' } }],
  },
  {
    id: 'social',
    resources: [
      { id: 'feed', levels: { read: 'feed:read' } },
      { id: 'people', levels: { read: 'people:read', edit: 'people:write' } },
      { id: 'likes', levels: { read: 'likes:read', edit: 'likes:write' } },
      { id: 'comments', levels: { read: 'comments:read', edit: 'comments:write' } },
      { id: 'notifications', levels: { read: 'notifications:read', edit: 'notifications:write' } },
    ],
  },
] as const;

type Levels = (typeof PERMISSION_GROUPS)[number]['resources'][number]['levels'];
// Distribute over the union so resources without a read (or edit) level still contribute their scopes.
type ValuesOf<T> = T extends unknown ? T[keyof T] : never;
export type Scope = ValuesOf<Levels>;
export type PermissionLevel = 'read' | 'edit' | 'delete';

const allScopes = (): Scope[] =>
  PERMISSION_GROUPS.flatMap((group) =>
    group.resources.flatMap((resource) => Object.values(resource.levels as Record<string, Scope>)),
  );

export const SCOPES = allScopes() as [Scope, ...Scope[]];

/**
Read scopes never change anything, so demo principals may hold them and MCP marks their tools read-only.
*/
export const isReadScope = (scope: Scope): boolean => scope.endsWith(':read');

// What each scope lets a client do, for the OAuth section of the OpenAPI document.
export const SCOPE_DESCRIPTIONS = {
  'profile:read': 'Read your profile and preferences',
  'profile:write': 'Change your name, units and avatar',
  'exports:read': 'List and download takeouts of your data, and server exports if you are an admin',
  'exports:write': 'Start and delete takeouts of your data, and server exports if you are an admin',
  'activities:read': 'Read your activities and training summaries',
  'activities:write': 'Create and edit activities',
  'activities:delete': 'Delete activities',
  'location:read': 'Read GPS coordinates and activity locations',
  'records:read': 'Read best efforts and matched routes',
  'photos:read': 'Read activity photos',
  'photos:write': 'Add, edit and remove activity photos',
  'activities:import': 'Import activity files',
  'workouts:read': 'Read strength workouts',
  'workouts:write': 'Log, edit and delete strength workouts',
  'routines:read': 'Read strength routines',
  'routines:write': 'Create, edit and delete strength routines',
  'exercises:read': 'Read exercises, strength bests and strength settings',
  'exercises:write': 'Create and edit exercises and strength settings',
  'live:read': 'Read your live activities',
  'live:write': 'Start, update, share and end live activities',
  'feed:read': 'Read your feed',
  'people:read': 'Read people, follows and follow requests',
  'people:write': 'Follow, unfollow, block and answer follow requests',
  'likes:read': 'Read likes',
  'likes:write': 'Like and unlike activities',
  'comments:read': 'Read comments',
  'comments:write': 'Write, edit and delete comments',
  'notifications:read': 'Read notifications',
  'notifications:write': 'Mark notifications as read',
} satisfies Record<Scope, string>;
