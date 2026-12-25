# Theme regressions

Build the SDK, web app and all four public sites, then run the suite from the
repository root in the Playwright image that CI uses:

```sh
docker run --rm --init --ipc=host --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/kondis" -w /kondis/e2e mcr.microsoft.com/playwright:v1.63.0-noble \
  node_modules/.bin/playwright test -c playwright.visual.config.ts
```

`pnpm --dir e2e test:visual` runs it without Docker. The four feed screenshots
then fail unless your system has the same fonts as the image.

The suite starts deterministic API fixtures and serves the actual production
builds. It does not require PostgreSQL or production credentials.

Coverage includes the feed at desktop and 390px widths, login, settings, activity
detail, both documentation sites and the API reference in light/dark mode. It
checks WCAG AA accessibility, missing mobile metrics, overflow, sidebar hit
testing, empty/error states, Swedish SSR/hydration, persisted/system appearance,
keyboard dismissal and photo-dialog focus. A 200-activity fixture verifies that
maps initialize only near the viewport and records the time to render the feed.

Feed screenshot baselines are committed for Chromium in that image, and CI runs in
it too, so the fonts are always the same. When Playwright is updated, change the
image tag here and in `.github/workflows/test.yml` to the same version, and
regenerate the baselines. Text falls back to a font without a bold weight in the
image, so the screenshots do not show font weights. Map tiles and web fonts are
excluded from pixel comparisons. Other pages attach screenshots to the HTML
report and have layout and accessibility assertions. To review an intentional
visual change:

```sh
docker run --rm --init --ipc=host --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/kondis" -w /kondis/e2e mcr.microsoft.com/playwright:v1.63.0-noble \
  node_modules/.bin/playwright test -c playwright.visual.config.ts --update-snapshots
pnpm --dir e2e exec playwright show-report playwright-report/visual
```

Review the resulting PNGs before committing them. Keep the real API/import
browser tests in `src/specs/browser`; fixtures do not replace integration tests.

To refresh the landing page previews, run `node e2e/src/visual/serve.ts` from the
repository root and `node e2e/src/visual/capture.mjs` in another terminal. The
capture renders three demo activities with the GPS routes from
`server/src/demo/demo-routes.ts`, real map tiles and the current theme. Check
out the `test/test-assets` submodule first, or the athletes show initials
instead of their avatars.
