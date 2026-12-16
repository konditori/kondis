# Kondis for iOS

The native iOS client for Kondis, a SwiftUI port of the [Android app](../android/README.md) with the same
features: the activity feed with offline cache, live updates and likes, activity details (route map,
splits, elevation, best efforts, photos, comments, editing), GPS recording with live tracking and an
offline upload queue, strength training (workout logging, rest timer, plate calculator, gyms, routines,
watching others' live workouts), profiles, people, settings, admin job queues, and sign-in behind an
OAuth/OIDC perimeter gateway.

## Layout

```text
ios/
├── project.yml        XcodeGen spec; the .xcodeproj is generated, never checked in
├── KondisCore/        Swift package: models, API client, calculations, formatting, OAuth, GPX, …
│                      Foundation only, so it builds and tests on Linux as well as macOS
├── Kondis/            the SwiftUI app (screens, view models, CoreLocation, MapKit, notifications)
├── KondisTests/       unit tests that need the app or UIKit
└── KondisUITests/     end-to-end tests against a stub Kondis server
```

Pure logic lives in KondisCore with tests ported from the Android unit tests; the app target holds what
needs Apple frameworks. App code is main-actor isolated by default (`SWIFT_DEFAULT_ACTOR_ISOLATION`).

Translations come from the shared catalog in [`../i18n`](../i18n), bundled as is. Call
`tr("key", arguments…)` for every user-visible string; `mise run //:i18n:check` rejects unknown keys and
hardcoded SwiftUI strings.

## Toolchain

- Xcode 26 (Swift 6.2), iOS 17 or newer
- [mise](https://mise.jdx.dev) installs XcodeGen, SwiftLint, SwiftFormat and xcbeautify at the pinned versions

## Run locally

```bash
mise install
mise run generate        # writes Kondis.xcodeproj
open Kondis.xcodeproj
```

Start the backend from the repository root with `mise run dev` and enter its address on the sign-in screen.
Debug builds install as **Kondis Dev** (`org.kondis.app.dev`) next to the release app (`org.kondis.app`),
and only they allow plain HTTP, for a server on the local network.

To run on a device, set your team: `KONDIS_TEAM_ID=ABCDE12345 mise run generate`, or choose it in Xcode.

## Verify

```bash
mise run format          # SwiftFormat, check only (format-fix to apply)
mise run check           # SwiftLint
mise run core-test       # KondisCore tests; also on Linux:
#   docker run --rm -v "$PWD/..:/src" -w /src/ios/KondisCore swift:6.2-noble swift test
mise run build           # simulator build, warnings as errors
mise run test            # unit and UI tests in the simulator
```

## Continuous integration and delivery

The iOS workflow tests KondisCore on Linux, runs SwiftFormat and SwiftLint, then builds the app and runs its
unit and UI tests in a simulator on macOS. A pull request build installs as **Kondis PR <number>**
(`org.kondis.app.pr<number>`); its simulator app is attached to the run and linked in a comment.

Builds of `main` and `ios-v*` tags are archived, signed and uploaded to TestFlight. Signing is managed by
Xcode through an App Store Connect API key, so no certificate or profile is stored in the repository. It
needs these repository secrets:

- `IOS_TEAM_ID`: the Apple Developer team ID
- `APP_STORE_CONNECT_KEY_ID` and `APP_STORE_CONNECT_ISSUER_ID`: the API key's ID and issuer
- `APP_STORE_CONNECT_KEY_BASE64`: the key's `.p8` file encoded with `base64`

The key needs the App Manager role (or Admin) so Xcode can create the distribution certificate and
profile, and the bundle ID `org.kondis.app` must be registered with an app record in App Store Connect.
Without the secrets, main builds skip the upload with a warning and tags fail. The build number is the
workflow run number; a tag such as `ios-v0.3.0` also sets the version to `0.3.0`.

## Platform notes

- **Recording** uses `CLLocationManager` with background location updates and a
  `CLBackgroundActivitySession`, so it continues with the screen off; iOS shows its location indicator where
  Android shows a foreground notification. Finished recordings are written as GPX and queued, then uploaded
  when there is a connection, including from a `BGProcessingTask`.
- **Strength** reminders (rest over, still working out?) are local notifications with actions.
- **Gateway sign-in** uses `ASWebAuthenticationSession` with PKCE and the same redirect URI as Android,
  `org.kondis.app://kondis.org/oauth-callback`, so one allow-list entry covers both apps. See
  [Signing in behind a perimeter gateway](../android/README.md#signing-in-behind-a-perimeter-gateway).
- **Maps** use MapKit rather than OpenStreetMap tiles.
