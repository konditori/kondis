# Kondis 😰

An open source, self-hosted fitness tracker.

Let's do to commercial fitness platforms what Immich did to photo hosting.

Kondis is usable but under fast-paced development.

The name is Nordic slang for "conditioning"

Main page: [kondis.org](https://kondis.org/).

## Community

* [Discord](https://discord.gg/jKjtYVe9uZ)
* [Reddit](https://www.reddit.com/r/kondis/)

## Documentation
Main documentation is available on the [documentation site](https://docs.kondis.org/).

## Completed features

* Job queues
* Strava takeout import
* Activity analysis and route map display
* Import .fit, .gpx, and .tcx files
* Android activity tracking
* iOS app
* Live activity tracking
* Multi user support
* Liking and commenting others activities
* Translations
* Similar route matching
* Android OIDC redirect for logins
* Demo app, deployed on Cloudflare
* MCP server
* Scoped API keys and OAuth for the REST API
* Videos on activities, including those in a Strava takeout

## Planned features (subject to change)
* Apple Watch support
* Audio coach with TTS during activities
* Audio coach with ETA if following known route
* Percieved effort tracking
* Full strava takeout compatibility, private notes, shoes, etc.
* Beat yourself, like Endomondo did
* Translation site such as weblate
* Power curve generation
* S3 support for file storage
* Peptalk during live runs, with TTS
* Auto-pause activities
* Power curves and other detailed stats
* Warn user about bad GPS recordings i.e. large jumps in tracks etc.
* Use weblate for translations (need to wait a few more weeks to be accepted)

## Self-hosting

Kondis runs with Docker Compose on x86-64 computers. There are no ARM images yet.

Download `docker-compose.yml` and `example.env` from the [latest release](https://github.com/konditori/kondis/releases/latest). Until the first stable release is out, take them from the [`docker` folder](docker) and set `KONDIS_VERSION=main` in `example.env`. Rename `example.env` to `.env`, fill in the passwords, then run `docker compose up -d`. `docker compose logs kondis-migrate` shows the setup token for creating the admin account. See the [installation guide](https://docs.kondis.org/) for details.

The images are published to `ghcr.io/konditori/kondis-*`. To build them from a checkout instead, add `docker/docker-compose.build.yml` (see the comment at the top of `docker/docker-compose.yml`).

`docker/docker-compose.yml` runs the [workerd deployment](deployment/workerd/README.md) together with its own PostgreSQL. Use the workerd guide directly to connect to a PostgreSQL server you already run.

## Development
Please see the [developer documentation site](https://developers.kondis.org/).

There is a separate [api reference site](https://developers.kondis.org/).

## License
Kondis is licensed under AGPL-3.0-or-later; see [LICENSE](./LICENSE).
