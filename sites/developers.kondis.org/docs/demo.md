---
title: Demo environment
---

# Demo environment

Kondis has a demo environment running at [demo.kondis.org](https://demo.kondis.org). This shows the features of Kondis without having to install anything.

The demo environment runs on Cloudflare; see the [Cloudflare deployment guide](./cloudflare) for how this is done.

The web and api workers serving the demo site have been deployed with `KONDIS_DEMO_MODE=true` which does the following:

- No authentication, it automatically logs in as the demo user John Doe
- It is read-only. Requests with a method other than GET, HEAD or OPTIONS return 405, except on the MCP endpoint, which takes POST
- No R2 storage, all images are statically deployed in the frontend
- No job queues, all activities are prepopulated

The demo environment has a number of sample activities loaded, including photos, comments, and likes by other (faked) users. Some of them are barbell workouts, so the strength records and progress curves have something to show.

In addition, there are two live activities on top of the page: a ride where you can follow the bike progress, and a strength workout by one of the people John follows. A Durable Object drives both. It sends a new data point for the ride every 10 seconds, and the same tick checks off the sets of the strength workout that are due. The workout is a fixed plan that follows the clock, so it needs no state of its own. When it is over, it is discarded and a new one starts.

The web frontend has static content only, and the activity photos are intentionally stored in there instead of something else like R2. We do this by statically generating all activity IDs on provisioning and then mapping the images to the same id.

## Deployment

Since there is no suitable database environment on Cloudflare, we run the demo database on a separate cloud machine. Due to limited resources on this machine, there is not enough memory and storage to deploy a full Kondis app in order to do database migrations and seeding. Instead, we run this through Github Actions that connects to the database over a Cloudflare tunnel and performs the provisioning. By having static, pre-generated uuids, we can then seed the web and api workers with static content as well without having to run job queues.

## PR previews

Each push to an in-repository PR that touches the demo's code starts a Cloudflare Workers Build for the `kondis-demo` Worker, the same way the documentation sites build. The build reports a check on the PR and comments with the Preview URL. The Preview runs the web app, API, and live-tracking Durable Objects in one Worker, with a stable URL named after the branch, such as `https://feat-my-change-kondis-demo.<account-subdomain>.workers.dev`. Cloudflare shortens long branch names and adds a hash, so the scripts read hostnames from the API rather than building them. The database and Hyperdrive configuration are named after the PR number, so renaming a branch keeps them.

The Demo Preview workflow in GitHub Actions runs only for PRs that change something the demo runs or is built from. A PR that changes only the phone apps, for example, gets no preview. The paths are listed in `.github/workflows/demo-preview.yml`. GitHub compares them with everything the PR changes, not only the last push. If a later push takes the last matching change out of the PR, the workflow stops running, and the database and Hyperdrive configuration stay as they are until the PR closes. To get a preview anyway, change a listed file in the PR. Cloudflare looks at each push instead, and builds whatever the paths when a push has no file changes or at least 20 commits. In a PR without a preview, such a build fails after 5 minutes because it has no database.

GitHub Actions creates an empty PostgreSQL database for the PR and its Hyperdrive configuration, then migrates and seeds it. On a PR's first push, the build waits up to 5 minutes for that configuration before deploying. Seeding ends by setting a `kondis-demo-seeded` comment on the database. Until the Worker can read that comment, it answers every request with a 503 waiting page that refreshes itself, or a JSON error for API clients. A `DemoDatabaseState` Durable Object records when the wait began. After 15 minutes, the page says the demo should be ready by now and points to the workflow run.

Later pushes recreate the database while the previous deployment keeps serving. Before recreating it, the workflow posts to `/__demo/database/primary/seeding` with the smoke-test service token so the waiting page's clock restarts. A ready deployment checks the database again every 30 seconds, so it shows the waiting page within about half a minute of a reseed starting. The state is kept per database slot. A Preview uses only `primary`; the main demo can later add `blue` and `green` slots for failover. The build skips commits that are no longer the PR head and branches without an open PR. GitHub Actions then waits for Cloudflare's build of the PR head commit. If a push changed only paths outside the build filter, it starts that build itself.

After the build, the workflow creates a hostname-based Cloudflare Access application for the Preview, named after the PR. Until then, the account-wide Access application for Worker Previews covers it. A failed run drops the database and Hyperdrive configuration but keeps the Preview, which then shows the waiting page. The smoke test checks that the smoke-test service token can fetch the seeded demo user and that an unauthenticated request is blocked. The Worker serves only the stable hostname, including for static assets. This keeps the deployment-specific URLs outside the application. Closing the PR removes the Preview and Access application, and GitHub Actions removes its Hyperdrive configuration, database, and role.

### Configure the preview project

1. Connect the `kondis-demo` Worker to `konditori/kondis` in Workers Builds. Keep its production `workers.dev` URL off and enable Preview URLs. Its Previews are the PR demos. The GitHub Demo workflow deploys its production version and removes the legacy web and API Workers after the smoke test succeeds.
2. Set the build root to the repository root and the deploy and Preview commands to `node deployment/demo/preview.mjs publish`. Leave the build command empty so Workers Builds installs dependencies on its default Node.js. Limit Preview builds to `web/*`, `server/*`, `packages/*`, `deployment/demo/*`, `test/test-assets`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, and `package.json`. Every path here must also be in the `paths` list of `.github/workflows/demo-preview.yml`, because the build fails if the workflow has not created the PR's Hyperdrive configuration. Restrict production builds to a path that never changes, because a push to `main` has no PR to preview.
3. The build token needs Workers Scripts write and Hyperdrive read access.
4. Production and PR Previews share the `kondis-demo` Worker and its exported Durable Object classes. The production deployment serves `demo.kondis.org` using the main demo Hyperdrive configuration.
5. In the GitHub `demo` environment, set `KONDIS_DEMO_PREVIEW_WORKER_TAG` to the Cloudflare Worker script tag and `KONDIS_DEMO_PREVIEW_ACCESS_POLICY_IDS` to the comma-separated reusable Access policy IDs for viewers and the smoke-test service token. Set the `KONDIS_DEMO_BUILDS_API_TOKEN` secret to a user-owned token with Workers Builds Configuration Edit and Access Apps and Policies Edit.
