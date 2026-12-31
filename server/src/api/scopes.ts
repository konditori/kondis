import type { Scope } from 'src/mcp/context';

/**
The scopes an API key or OAuth access token needs for each `/api/v1` operation, keyed by method and OpenAPI path.
A credential must hold every listed scope. Operations missing from this table are open only to signed-in
sessions, so new routes stay closed to third-party apps until someone adds them here. Reading coordinates or an
activity's location also needs `location:read`; write endpoints blank the location they echo back instead (see
canReadLocation).
*/
export const ROUTE_SCOPES: Readonly<Record<string, readonly Scope[]>> = {
  // Account
  'GET /auth/me': ['profile:read'],
  'PATCH /users/me': ['profile:write'],
  'POST /users/me/avatar': ['profile:write'],
  'DELETE /users/me/avatar': ['profile:write'],
  'GET /users/{id}/avatar': ['profile:read'],

  // Exports. A server export also needs the key's owner to be an admin.
  'GET /exports': ['exports:read'],
  'GET /exports/{id}': ['exports:read'],
  'GET /exports/{id}/parts/{index}': ['exports:read'],
  'POST /exports': ['exports:write'],
  'DELETE /exports/{id}': ['exports:write'],

  // Activities
  'GET /activities': ['activities:read', 'location:read'],
  'GET /activities/{id}': ['activities:read', 'location:read'],
  'GET /activities/tags': ['activities:read'],
  'POST /activities': ['activities:write'],
  'PUT /activities/{id}': ['activities:write'],
  'DELETE /activities/{id}': ['activities:delete'],
  'GET /activities/best-efforts': ['records:read'],
  'GET /activities/best-efforts/{sport}/{type}': ['records:read'],
  'GET /activities/{id}/matched-routes': ['records:read', 'location:read'],
  'GET /activities/{id}/images': ['photos:read'],
  // The original variant also needs `location:read`, which the route itself checks.
  'GET /activity-images/{imageId}/{variant}': ['photos:read'],
  'POST /activities/{id}/images': ['photos:write'],
  'PATCH /activities/{activityId}/images/{imageId}': ['photos:write'],
  'DELETE /activities/{activityId}/images/{imageId}': ['photos:write'],
  // Videos are kept with an activity's photos, so the photo scopes cover them.
  'GET /activities/{id}/videos': ['photos:read'],
  'GET /activities/{activityId}/videos/{videoId}': ['photos:read'],
  'POST /activities/{id}/videos': ['photos:write'],
  'PUT /activities/{activityId}/videos/{videoId}/upload': ['photos:write'],
  'POST /upload/activity': ['activities:import'],
  'GET /uploads': ['activities:import'],
  'GET /uploads/{uploadId}': ['activities:import'],

  // Strength training
  'GET /strength/workouts': ['workouts:read'],
  'GET /strength/workouts/active': ['workouts:read', 'location:read'],
  'GET /strength/workouts/{id}': ['workouts:read', 'location:read'],
  'GET /strength/workouts/{id}/live': ['workouts:read'],
  'POST /strength/workouts': ['workouts:write'],
  'PATCH /strength/workouts/{id}': ['workouts:write'],
  'DELETE /strength/workouts/{id}': ['workouts:write'],
  'POST /strength/workouts/{id}/ops': ['workouts:write'],
  'POST /strength/workouts/{id}/finish': ['workouts:write'],
  'POST /strength/import/strengthlog': ['workouts:write'],
  'GET /strength/import/strengthlog/{id}': ['workouts:write'],
  'GET /strength/routines': ['routines:read'],
  'POST /strength/routines': ['routines:write'],
  'PUT /strength/routines/{id}': ['routines:write'],
  'DELETE /strength/routines/{id}': ['routines:write'],
  'GET /strength/exercises': ['exercises:read'],
  'GET /strength/exercises/{id}': ['exercises:read'],
  // An exercise's context is its history across your workouts.
  'GET /strength/exercises/{id}/context': ['exercises:read', 'workouts:read'],
  'GET /strength/bests': ['exercises:read'],
  'GET /strength/preferences': ['exercises:read'],
  'POST /strength/exercises': ['exercises:write'],
  'PATCH /strength/exercises/{id}': ['exercises:write'],
  'PATCH /strength/exercises/{id}/preference': ['exercises:write'],
  'PATCH /strength/preferences': ['exercises:write'],

  // Live tracking
  'GET /live-activities': ['live:read', 'location:read'],
  'GET /live-activities/{id}': ['live:read', 'location:read'],
  'POST /live-activities': ['live:write'],
  'PATCH /live-activities/{id}': ['live:write'],
  'DELETE /live-activities/{id}': ['live:write'],
  'POST /live-activities/{id}/points': ['live:write'],
  'POST /live-activities/{id}/share': ['live:write'],
  'DELETE /live-activities/{id}/share': ['live:write'],

  // Social
  'GET /feed': ['feed:read', 'location:read'],
  'GET /people': ['people:read'],
  'GET /people/{id}': ['people:read'],
  'GET /people/{id}/activities': ['people:read', 'location:read'],
  'GET /people/{id}/activities/totals': ['people:read'],
  'GET /people/{id}/records': ['people:read'],
  'GET /follow-requests': ['people:read'],
  'POST /people/{id}/follow-request': ['people:write'],
  'DELETE /people/{id}/follow-request': ['people:write'],
  'DELETE /people/{id}/follow': ['people:write'],
  'PUT /people/{id}/block': ['people:write'],
  'DELETE /people/{id}/block': ['people:write'],
  'POST /follow-requests/{id}/accept': ['people:write'],
  'DELETE /follow-requests/{id}': ['people:write'],
  'GET /activities/{id}/likes': ['likes:read'],
  'PUT /activities/{id}/like': ['likes:write'],
  'DELETE /activities/{id}/like': ['likes:write'],
  'GET /activities/{id}/comments': ['comments:read'],
  'POST /activities/{id}/comments': ['comments:write'],
  'PATCH /activities/{activityId}/comments/{commentId}': ['comments:write'],
  'DELETE /activities/{activityId}/comments/{commentId}': ['comments:write'],
  'GET /notifications': ['notifications:read'],
  'PATCH /notifications/read': ['notifications:write'],
};

// Hono stores `/activities/:id` (and `:id{regex}`) where OpenAPI has `/activities/{id}`.
export const toOpenApiPath = (path: string) => path.replaceAll(/:(\w+)(\{[^}]*\})?/g, '{$1}');

export const routeScopes = (method: string, path: string): readonly Scope[] | undefined =>
  ROUTE_SCOPES[`${method.toUpperCase()} ${toOpenApiPath(path)}`];
