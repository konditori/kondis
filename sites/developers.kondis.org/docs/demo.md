---
title: Demo environment
---

# Demo environment

Kondis has a demo environment running at [demo.kondis.org](https://demo.kondis.org). This shows the features of Kondis without having to install anything.

The demo environment runs on Cloudflare; see the [Cloudflare deployment guide](./cloudflare) for how this is done.

The web and api workers serving the demo site have been deployed with `KONDIS_DEMO_MODE=true` which does the following:

- No authentication, it automatically logs in as the demo user John Doe
- POST and PUT requests are disabled and return 403
- No R2 storage, all images are statically deployed in the frontend
- No job queues, all activities are prepopulated

The demo environment has a number of sample activities loaded, including photos, comments, and likes by other (faked) users. In addition, there is a live ride on top of the page where you can follow the bike progress. The live run is done with a Durable Object that sends a new data point every 10 seconds.

The web frontend has static content only, and the activity photos are intentionally stored in there instead of something else like R2. We do this by statically generating all activity IDs on provisioning and then mapping the images to the same id.

## Deployment

Since there is no suitable database environment on Cloudflare, we run the demo database on a separate cloud machine. Due to limited resources on this machine, there is not enough memory and storage to deploy a full Kondis app in order to do database migrations and seeding. Instead, we run this through Github Actions that connects to the database over a Cloudflare tunnel and performs the provisioning. By having static, pre-generated uuids, we can then seed the web and api workers with static content as well without having to run job queues.

## PR previews

GitHub Actions seeds a PostgreSQL database for each in-repository PR and creates its Hyperdrive binding. It then asks Cloudflare Workers Builds to check out and build the same PR head commit. The Preview runs the web app, API, and live-tracking Durable Objects in one Worker, with a stable URL at `https://pr-NNN-kondis-demo-preview.<account-subdomain>.workers.dev`.

The workflow creates a hostname-based Cloudflare Access application before starting the build. The smoke test checks that the existing service token can fetch the seeded demo user and that an unauthenticated request is blocked. The Worker serves only the stable hostname, including for static assets. This keeps the deployment-specific URLs outside the application. Closing the PR removes the Preview and Access application, and GitHub Actions removes its Hyperdrive configuration, database, and role.

### Configure the preview project

1. Connect the dedicated `kondis-demo-preview` Worker to `konditori/kondis` in Workers Builds. Keep its production `workers.dev` URL off and enable Preview URLs. Use manual builds only. Disable automatic Preview builds and exclude repository paths from the production build trigger so push events cannot race database seeding.
2. Set the build root to the repository root, the build command to `pnpm install --frozen-lockfile`, and the deploy command to `node deployment/demo/preview.mjs publish`. Set `SKIP_DEPENDENCY_INSTALL=1` and `NODE_VERSION=26.14.0` in its build variables. The repository pins pnpm. The build needs `CLOUDFLARE_ACCOUNT_ID` and a deployment credential available as `CLOUDFLARE_API_TOKEN` with Workers write and Hyperdrive read access.
3. In the GitHub `demo` environment, set `KONDIS_DEMO_PREVIEW_WORKER_TAG` to the Cloudflare Worker script tag and `KONDIS_DEMO_PREVIEW_ACCESS_POLICY_IDS` to the comma-separated reusable Access policy IDs for viewers and the smoke-test service token. Set the `KONDIS_DEMO_BUILDS_API_TOKEN` secret to a user-owned token with Workers Builds Configuration Edit and Access Apps and Policies Write.
