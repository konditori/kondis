---
sidebar_position: 6
title: Authenticating as a third-party app
---

# Authenticating as a third-party app

This page is for programs that call the Kondis API on someone's behalf, for example a self-hosted Zwift server that uploads finished rides. Such an app should never see the person's password or keep a session token from `POST /auth/login`. It uses an API key or an OAuth access token instead. Both kinds of credential carry scopes, and the person can revoke either one under **Settings → Connected apps**.

## Sending the credential

Send the key or token in the `Authorization` header on every request under `/api/v1`:

```http
GET /api/v1/auth/me HTTP/1.1
Host: kondis.example.com
Authorization: Bearer kondis_3f9c…
```

Keys and access tokens look like `kondis_` followed by 64 hex characters. Kondis doesn't accept them in cookies.

## Scopes

A request goes through only when the credential holds every scope the operation lists. A resource has up to three levels: `:read`, `:write` (create and edit) and, for activities, `:delete`. No level includes another, so an app that edits activities and reads them back needs both `activities:read` and `activities:write`.

Reading coordinates or where an activity took place also takes `location:read`. Write endpoints don't ask for it. When the credential lacks it, they return the activity or workout with `location` set to `null`.

The original file of a photo or video can hold the coordinates its camera wrote, so it needs `location:read` too. Without that scope, `original` is `null` wherever photos and videos are returned, and `GET /activity-images/{imageId}/original` gets a `403`. The `thumbnail`, `preview` and `video` variants carry no coordinates and need only `photos:read`.

| Scope | Lets the app | Operations |
| --- | --- | --- |
| `profile:read` | Read the person's profile and avatars | `GET /auth/me`, `GET /users/{id}/avatar` |
| `profile:write` | Change their name, units and avatar | `PATCH /users/me`, `POST /users/me/avatar`, `DELETE /users/me/avatar` |
| `activities:read` | Read activities and tags | `GET /activities` and `GET /activities/{id}` (with `location:read`), `GET /activities/tags` |
| `activities:write` | Create and edit activities | `POST /activities`, `PUT /activities/{id}` |
| `activities:delete` | Delete activities | `DELETE /activities/{id}` |
| `location:read` | Read GPS tracks and activity locations | Needed with the resource's own scope on every read that returns coordinates, and for the originals of photos and videos |
| `records:read` | Read best efforts and matched routes | `GET /activities/best-efforts`, `GET /activities/best-efforts/{sport}/{type}`, `GET /activities/{id}/matched-routes` (with `location:read`) |
| `photos:read` | Read activity photos and videos | `GET /activities/{id}/images`, `GET /activity-images/{imageId}/{variant}` (the `original` variant with `location:read`), `GET /activities/{id}/videos`, `GET /activities/{activityId}/videos/{videoId}` |
| `photos:write` | Add, edit and remove activity photos and videos | `POST /activities/{id}/images`, `PATCH` and `DELETE /activities/{activityId}/images/{imageId}`, `POST /activities/{id}/videos`, `PUT /activities/{activityId}/videos/{videoId}/upload` |
| `activities:import` | Upload activity files and follow their progress | `POST /upload/activity`, `GET /uploads`, `GET /uploads/{uploadId}` |
| `workouts:read` | Read strength workouts | `GET /strength/workouts`, `GET /strength/workouts/{id}/live`; `GET /strength/workouts/active` and `GET /strength/workouts/{id}` with `location:read` |
| `workouts:write` | Log, edit, finish and delete strength workouts, and import from StrengthLog | `POST /strength/workouts`, `PATCH` and `DELETE /strength/workouts/{id}`, `POST /strength/workouts/{id}/ops`, `POST /strength/workouts/{id}/finish`, `/strength/import/strengthlog` |
| `routines:read` | Read strength routines | `GET /strength/routines` |
| `routines:write` | Create, edit and delete routines | `POST /strength/routines`, `PUT` and `DELETE /strength/routines/{id}` |
| `exercises:read` | Read exercises, strength bests and strength settings | `GET /strength/exercises`, `GET /strength/exercises/{id}`, `GET /strength/bests`, `GET /strength/preferences`; `GET /strength/exercises/{id}/context` with `workouts:read` |
| `exercises:write` | Create and edit exercises and strength settings | `POST /strength/exercises`, `PATCH /strength/exercises/{id}`, `PATCH /strength/exercises/{id}/preference`, `PATCH /strength/preferences` |
| `live:read` | Read live activities | `GET /live-activities` and `GET /live-activities/{id}` (with `location:read`) |
| `live:write` | Start, update, share and end live activities | `POST /live-activities`, `PATCH` and `DELETE /live-activities/{id}`, `POST /live-activities/{id}/points`, `POST` and `DELETE /live-activities/{id}/share` |
| `feed:read` | Read the feed | `GET /feed` (with `location:read`) |
| `people:read` | Read people, their totals and records, and follow requests | `GET /people`, `GET /people/{id}`, `GET /people/{id}/activities/totals`, `GET /people/{id}/records`, `GET /follow-requests`; `GET /people/{id}/activities` with `location:read` |
| `people:write` | Follow, unfollow, block and answer follow requests | `/people/{id}/follow-request`, `DELETE /people/{id}/follow`, `/people/{id}/block`, `/follow-requests/{id}` |
| `likes:read` | Read likes | `GET /activities/{id}/likes` |
| `likes:write` | Like and unlike activities | `PUT` and `DELETE /activities/{id}/like` |
| `comments:read` | Read comments | `GET /activities/{id}/comments` |
| `comments:write` | Write, edit and delete comments | `POST /activities/{id}/comments`, `PATCH` and `DELETE /activities/{activityId}/comments/{commentId}` |
| `notifications:read` | Read notifications | `GET /notifications` |
| `notifications:write` | Mark notifications as read | `PATCH /notifications/read` |
| `exports:read` | List and download takeouts, and server exports for an admin's key | `GET /exports`, `GET /exports/{id}`, `GET /exports/{id}/parts/{index}` |
| `exports:write` | Start and delete takeouts, and server exports for an admin's key | `POST /exports`, `DELETE /exports/{id}` |

The [API reference](https://api.kondis.org/) shows the scopes for each operation in its security requirements and in the `x-kondis-scopes` field.

All other endpoints accept signed-in sessions only. That covers sign-in, sessions, managing connections, the Strava archive import and admin endpoints. New endpoints also start out session-only until they are given a scope.

### Errors

- `401` with `WWW-Authenticate: Bearer error="invalid_token"`: the credential is unknown, expired or revoked, or it was issued for a different resource (see [Audience](#audience)).
- `403` with `WWW-Authenticate: Bearer error="insufficient_scope"`: the credential is missing a scope. The response body lists the missing scopes in `scopes`.
- `403` with the message `This endpoint needs a signed-in session`: keys and tokens can't call this endpoint.
- `403` with the message `This API key cannot be used from your IP address`: the key is limited to IP addresses and the request came from somewhere else.
- `429` with `Retry-After`: each key or token can make 120 requests a minute, and all the keys and tokens for one account share a limit of 240 a minute.

## API keys

An API key is the simplest option when the person runs the app themselves. They create one under **Settings → Connected apps → Create an API key**, pick its scopes and set it to expire after 7 days, 30 days, 90 days (the default), 1 year or any number of days up to 365. Kondis shows the key once, and the person pastes it into your app's settings.

A key can also be limited to up to 20 IP addresses or CIDR ranges, such as `203.0.113.7` or `2001:db8::/32`. Requests from anywhere else get a `403`. Kondis has to know the caller's address for this to work: behind a reverse proxy, set `KONDIS_TRUST_PROXY_HEADERS=true` so it reads the address the proxy wrote last in `X-Forwarded-For` (see [client addresses](https://docs.kondis.org/install/installation#client-addresses)). On Cloudflare Workers it reads `CF-Connecting-IP`, with no setting needed. When it can't tell the address, a limited key is refused.

A key works on both the REST API and the [MCP endpoint](./mcp).

## OAuth

OAuth fits better when many people use your app, or when people should approve access in Kondis rather than copy a key. It needs the server administrator to set `KONDIS_MCP_PUBLIC_URL`, and the origin of that URL acts as the authorization server. Kondis supports the authorization code flow with PKCE (`S256`) for public clients. There are no client secrets.

1. Discover the endpoints: `GET /.well-known/oauth-protected-resource/api/v1` names the resource and the authorization server, and `GET /.well-known/oauth-authorization-server` lists the endpoints.
2. Register your app by sending `client_name` and `redirect_uris` as JSON to `POST /oauth/register`. Redirect URIs must use HTTPS, or HTTP on a loopback address. Keep the `client_id` from the response.
3. Send the person to `/oauth/authorize` with `response_type=code`, `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method=S256`, `scope` (scopes separated by spaces) and `resource=https://kondis.example.com/api/v1`. Kondis signs them in if needed, then shows a consent screen with your app's name and the scopes you asked for. Their answer comes back to your redirect URI as `code` or `error=access_denied`.
4. Exchange the code with `POST /oauth/token` as a form with `grant_type=authorization_code`, `client_id`, `code`, `redirect_uri`, `code_verifier` and the same `resource`. The access token lasts one hour. The refresh token lasts 30 days and changes each time you use it.
5. Refresh by sending `grant_type=refresh_token`, `client_id`, `refresh_token` and `resource` to `POST /oauth/token`. Store the new refresh token, because the old one stops working.
6. Call `POST /oauth/revoke` with `token` and `client_id` when the person disconnects your app.

### Audience

The `resource` you request decides where a token works:

- `https://kondis.example.com/api/v1` gives a token for the REST API only.
- `https://kondis.example.com/mcp` gives a token for the MCP endpoint only.

A refresh token only issues tokens for the resource it was first issued for.

## Example: upload a ride

With a key that holds `activities:import`:

```sh
curl https://kondis.example.com/api/v1/upload/activity \
  -H "Authorization: Bearer $KONDIS_KEY" \
  -F file=@ride.fit
```

Kondis replies `201` with an `uploadId` and imports the file in the background. The same key can then poll `GET /api/v1/uploads/{uploadId}` until the upload is parsed. [Uploading activities](./activity-uploads) covers the optional fields, retries with `externalId` and the upload statuses.
