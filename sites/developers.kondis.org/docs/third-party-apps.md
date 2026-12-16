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

A request goes through only when the credential holds every scope the operation lists.

| Scope | Lets the app | Operations |
| --- | --- | --- |
| `profile:read` | Read the person's profile | `GET /auth/me` |
| `activities:read` | Read activities, best efforts and activity images | `GET /activities/tags`, `GET /activities/best-efforts/{sport}/{type}`, `GET /activities/{id}/matched-routes`, `GET /activities/{id}/images`, `GET /activity-images/{imageId}/{variant}` |
| `location:read` | Read GPS tracks | Needed together with `activities:read` for `GET /activities` and `GET /activities/{id}`, because both return GPS tracks |
| `activities:write` | Create and edit activities | `POST /activities`, `PUT /activities/{id}` |
| `activities:import` | Upload activity files and follow their progress | `POST /upload/activity`, `GET /uploads`, `GET /uploads/{uploadId}` |

The [API reference](https://api.kondis.org/) shows the scopes for each operation in its security requirements and in the `x-kondis-scopes` field.

All other endpoints accept signed-in sessions only. That covers sign-in, sessions, account settings, managing connections, social features, strength training, live activities and admin endpoints. Deleting activities is session-only too. New endpoints also start out session-only until they are given a scope.

### Errors

- `401` with `WWW-Authenticate: Bearer error="invalid_token"`: the credential is unknown, expired or revoked, or it was issued for a different resource (see [Audience](#audience)).
- `403` with `WWW-Authenticate: Bearer error="insufficient_scope"`: the credential is missing a scope. The response body lists the missing scopes in `scopes`.
- `403` with the message `This endpoint needs a signed-in session`: keys and tokens can't call this endpoint.
- `429` with `Retry-After`: each key or token can make 120 requests a minute, and all the keys and tokens for one account share a limit of 240 a minute.

## API keys

An API key is the simplest option when the person runs the app themselves. They create one under **Settings → Connected apps → Create an API key**, pick its scopes and set it to expire after 1 to 365 days (90 by default). Kondis shows the key once, and the person pastes it into your app's settings.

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
