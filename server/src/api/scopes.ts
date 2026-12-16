import type { Scope } from 'src/mcp/context';

/**
The scopes an API key or OAuth access token needs for each `/api/v1` operation, keyed by method and OpenAPI path.
A credential must hold every listed scope. Operations missing from this table are open only to signed-in
sessions, so new routes stay closed to third-party apps until someone adds them here.
*/
export const ROUTE_SCOPES: Readonly<Record<string, readonly Scope[]>> = {
  'GET /auth/me': ['profile:read'],
  // Activity lists and details carry GPS tracks.
  'GET /activities': ['activities:read', 'location:read'],
  'GET /activities/{id}': ['activities:read', 'location:read'],
  'GET /activities/tags': ['activities:read'],
  'GET /activities/best-efforts/{sport}/{type}': ['activities:read'],
  'GET /activities/{id}/matched-routes': ['activities:read'],
  'GET /activities/{id}/images': ['activities:read'],
  'GET /activity-images/{imageId}/{variant}': ['activities:read'],
  'POST /activities': ['activities:write'],
  'PUT /activities/{id}': ['activities:write'],
  'POST /upload/activity': ['activities:import'],
  'GET /uploads': ['activities:import'],
  'GET /uploads/{uploadId}': ['activities:import'],
};

// Hono stores `/activities/:id` (and `:id{regex}`) where OpenAPI has `/activities/{id}`.
export const toOpenApiPath = (path: string) => path.replaceAll(/:(\w+)(\{[^}]*\})?/g, '{$1}');

export const routeScopes = (method: string, path: string): readonly Scope[] | undefined =>
  ROUTE_SCOPES[`${method.toUpperCase()} ${toOpenApiPath(path)}`];
