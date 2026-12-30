# Kondis for Android

The native Android client for Kondis. It is an offline-friendly Jetpack Compose app that connects directly to a self-hosted Kondis API.

## Current milestone

- Activity feed with search, pagination, offline Room cache, route previews, and metric/imperial formatting
- Activity details with route, summary metrics, and kilometre splits
- Foreground GPS recording with pause/resume, elapsed time, distance filtering, and a persistent notification
- GPX generation, durable Room queueing, WorkManager retry, and upload through the existing `POST /api/v1/upload/activity` endpoint
- Configurable self-hosted server URL and unit preference through DataStore
- Light/dark Material 3 UI, edge-to-edge layout, adaptive icon, and Navigation 3 state restoration

This is the greenfield foundation, not yet a feature-complete Strava replacement. Planned product areas include resumable upload work, Health Connect, sensors, richer analysis, editing, social/group features, and Wear OS.

## Toolchain

- Android Studio with JDK 17 or newer (JDK 21 is recommended)
- Android SDK 37
- Minimum Android version: Android 8.0 (API 26)

The versions of Kotlin, the Android Gradle Plugin and the libraries are pinned in [`gradle/libs.versions.toml`](gradle/libs.versions.toml), and that of Gradle in [`gradle/wrapper/gradle-wrapper.properties`](gradle/wrapper/gradle-wrapper.properties). The project uses stable releases rather than alpha or beta artifacts.

## Run locally

Start the Kondis backend from the repository root:

```bash
mise run dev
```

Open this directory in Android Studio and run the `app` configuration, or use:

```bash
./gradlew :app:installDebug
```

Debug builds install as **Kondis Dev** (`org.kondis.app.dev`), so they sit next to the release app
(`org.kondis.app`) and you can point each at a different server.

Enter the self-hosted server URL on the sign-in screen. The app does not assume a default deployment.

Kondis Dev also connects over plain HTTP, for a server on your own computer or local network. The release app
only connects over HTTPS.

## Verify

```bash
./gradlew ktlintCheck :app:lintDebug :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease
```

The repository uses mise for its pinned JavaScript/server toolchain. If you are
starting from a fresh checkout, run `mise install` from the repository root before
starting the backend. Android verification itself runs through the Gradle wrapper;
use Android Studio's JDK 17+ or another JDK 17+ installation.

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

Use `./gradlew ktlintFormat` to automatically fix most Kotlin formatting failures.

## Continuous integration and delivery

The Android GitHub Actions workflow runs ktlint, Android lint, unit tests, an emulator end-to-end sync
test, and both debug and minified release builds. Kotlin compiler warnings and Android lint warnings fail
the build. Gradle deprecation warnings are logged without failing CI because AGP and KSP still use deprecated APIs.
Successful builds on `main` publish a downloadable debug APK in the workflow run.

In GitHub branch protection, require the `Lint`, `Unit tests`, `Build` and `Emulator E2E` checks of the Android
workflow before merging.
Dependabot checks the Gradle and GitHub Actions dependencies weekly and opens grouped update pull requests.

Successful builds on `main` also sign both apps and publish them as a prerelease of their own, tagged
`android-main-<run number>`. Releases in this repository are immutable, so a build is never replaced;
the workflow keeps the newest three main builds and deletes the rest. Find the latest under
[Releases](https://github.com/konditori/kondis/releases):

- Kondis: `kondis.org.apk`, for ARM devices (use Kondis Dev on an x86 emulator)
- Kondis Dev: `kondis.org-dev.apk`

Their version names end in the commit they were built from (for example `0.2.0+60105b1`). Each app is
always signed with the same key, so each build installs over the last. A Kondis Dev installed with
`installDebug` uses your local debug key instead, so uninstall it before switching to the published one
(or the reverse).

Tags matching `android-v*` also create a signed GitHub prerelease.

Two keys are used. The release key signs only Kondis, on `main` and on tags. The dev key signs Kondis
Dev and every pull request APK, so each build of a pull request installs over the last. Pull request
code runs with the dev key, so it must never be the release key. Pull requests from forks and from
Dependabot get no secrets, so their APKs use the runner's throwaway debug key.

Each key is stored in four repository secrets, `ANDROID_SIGNING_*` for the release key and
`ANDROID_DEV_SIGNING_*` for the dev key:

- `…_KEY_BASE64`: the keystore encoded with `base64`
- `…_STORE_PASSWORD`: the keystore password
- `…_KEY_ALIAS`: the signing-key alias
- `…_KEY_PASSWORD`: the signing-key password

To sign locally, set the matching `KONDIS_SIGNING_*` or `KONDIS_DEV_SIGNING_*` variables
(`_KEYSTORE` holding the keystore's path, plus the same three passwords and alias).

For example, release version `0.2.0` with `git tag android-v0.2.0` followed by
`git push origin android-v0.2.0`. Keep the original keystore and passwords backed up securely: Android
updates must be signed with the same key.

## Architecture

The app follows Android's recommended single-activity, unidirectional-data-flow architecture:

```text
Compose screens → Hilt ViewModels → repositories → Retrofit / Room / DataStore
                                    ↘ foreground recording service → GPS → GPX upload
```

- UI state is exposed as immutable `StateFlow` values and collected with lifecycle awareness.
- Room is the local source of truth for activity browsing, so cached workouts remain visible offline.
- Retrofit models mirror `../open-api/kondis-openapi-specs.json`; unknown response fields are tolerated for forward compatibility.
- Navigation 3 owns a serializable back stack, including activity detail keys.
- The recording service owns location updates while a workout is active. It requires precise location and uses a low-importance foreground notification.
- Server URL and unit system are user-owned settings; the server URL has no default.

Keep Android-specific behavior inside `data`, `recording`, and `ui` packages. Introduce additional Gradle modules when independent feature ownership or build performance makes the boundary useful; a single module keeps this first vertical slice easy to change.

## Signing in behind a perimeter gateway

Some self-hosted deployments sit behind a perimeter gateway such as [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) rather than being reachable directly. On every sign-in attempt, the app first calls `GET /api/v1/auth/capabilities` without any credentials and inspects the response:

- A clean `200` means there is no gateway; the app shows the normal Kondis email/password form.
- A `401` advertising OAuth/OIDC discovery metadata (RFC 8414/RFC 9728 — this is what Cloudflare Access sends once [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) is enabled) opens the identity provider's login page in an [Auth Tab](https://developer.android.com/develop/ui/views/layout/webapps/auth-tab) (`androidx.browser.auth.AuthTabIntent`) — never a WebView, see `ExternalAuthManager`'s KDoc for why — then shows the Kondis email/password form once that completes.
- Anything else (a `302` to a login page, a gateway with no Managed OAuth) is reported to the user as unsupported; this app never scrapes a browser cookie to work around it.

This is provider-neutral: any authorization server that supports RFC 7591 dynamic client registration works, not just Cloudflare Access. Manually configured (non-DCR) providers are not yet supported.

The OAuth redirect uses the app-owned custom URI `org.kondis.app://kondis.org/oauth-callback`. It does not depend on a Kondis-hosted service or on any self-hosted server exposing a callback route.

Its scheme is the reverse of kondis.org, as RFC 8252 recommends. It also names a host, because consent screens such as Cloudflare Access's show the redirect URI's host, and a URI without one (such as the earlier `app.kondis:///oauth-callback`) shows up as "null". Kondis, Kondis Dev and pull request builds all use the same URI, so one allow-list entry covers them all.

On the Cloudflare Access side, enable Managed OAuth on the application and add `org.kondis.app://kondis.org/oauth-callback` to **Allowed redirect URIs**. Cloudflare requires custom-scheme redirect URIs to match exactly.

## Recording notes

Starting a workout must happen while the app is visible. Android then allows the location foreground service to continue through screen-off and background use. Finishing writes a GPX file to private app storage and queues the workout in Room. WorkManager uploads queued files when connectivity is available; a failed upload leaves both the GPX and the local workout visible until a later retry succeeds.

An active recording is also saved to private app storage as it goes, so it continues or can be saved if Android ends the app.
