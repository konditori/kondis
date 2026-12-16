---
title: Uploading activities
---

# Uploading activities from another app

An app that records workouts can send each finished activity to Kondis as a `.fit`, `.tcx` or `.gpx` file. Kondis stores the file at once and parses it in the background, so an upload takes two steps: send the file, then ask for its status until it is done.

Every request goes to your server's API under `/api/v1` and needs an `Authorization: Bearer` header, like the rest of the [API](https://api.kondis.org/). An app should send an API key or OAuth token with the `activities:import` scope, which covers all three upload endpoints on this page. [Authenticating as a third-party app](./third-party-apps) explains how to get one.

## Send the file

`POST /api/v1/upload/activity` takes a `multipart/form-data` body. `file` is required. The other fields are optional text:

| Field | Limit | What it does |
| --- | --- | --- |
| `externalId` | 255 characters | Your own id for the activity, unique for each Kondis user. Use it to retry safely. |
| `name` | 200 characters | Activity name. Replaces the name in the file. |
| `description` | 10,000 characters | Activity description. Replaces the one in the file. |
| `sport` | an activity type | Such as `ride`, `run` or `virtual_ride`. Replaces the sport read from the file. |
| `source` | 64 characters | A short name for your app, such as `zluggish`. Kondis keeps it with the upload. |

An empty field counts as not sent. A `sport` that is not one of the activity types listed under `GET /api/v1/activities/types`, or a field over its limit, gets `400`.

```bash
curl https://kondis.example.com/api/v1/upload/activity \
  -H "Authorization: Bearer $TOKEN" \
  -F file=@ride.fit \
  --form-string externalId=zluggish:home:1234 \
  --form-string sport=virtual_ride \
  --form-string source=zluggish
```

A new upload answers `201`:

```json
{
  "uploadId": "0f8d6f3e-2a51-4a2b-9a39-6f0c8f0f6b9e",
  "status": "queued",
  "error": null,
  "activityId": null,
  "externalId": "zluggish:home:1234",
  "source": "zluggish",
  "byteSize": 48213,
  "createdAt": "2026-12-16T18:04:11.402Z",
  "queued": true
}
```

## Retry with the same externalId

If you send an `externalId` that your user has already uploaded, Kondis stores nothing and answers `200` with the earlier upload as it is now, with `queued: false`. Kondis does not compare the new file with the old one. When a request times out or the connection drops, send it again with the same `externalId`: you get the upload from the first attempt, or a new one if the first never arrived.

To find an upload by your own id without sending the file again, use `GET /api/v1/uploads?externalId=...`. It answers `{ "uploads": [...] }` with the matching upload, or an empty list.

## Poll for the result

`GET /api/v1/uploads/{uploadId}` returns the same fields as the upload response, without `queued`. Poll it every few seconds until `status` is `parsed`, `duplicate` or `failed`:

| `status` | Meaning |
| --- | --- |
| `queued` | The file is stored and waiting for the server to read it. |
| `processing` | The file has been read and is being parsed. |
| `parsed` | Done. `activityId` is the new activity. |
| `duplicate` | The user had already uploaded a file with the same bytes. `activityId` is that existing activity. |
| `failed` | The file could not be processed. `error` says why, for example `File is not a valid FIT file`. |

A `duplicate` upload still has its own `uploadId` and keeps the `externalId` you sent, so you can find it again later. Sending the same `externalId` after a `failed` upload returns that failed upload, so send a corrected file with a new `externalId`. An upload that belongs to another user, or does not exist, answers `404`.

The fields you send apply only to a new activity. A duplicate leaves the existing activity as it is.

## Limits

An activity file can be at most 64 MiB. Send one file per request.
