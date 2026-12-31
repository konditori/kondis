import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { findOrStartBuild } from "./build-wait.mjs";
import { cleanStagedDemoMedia, stageDemoMedia } from "./media.mjs";

const worker = "kondis-demo";
const repository = "konditori/kondis";
const root = fileURLToPath(new URL("../../", import.meta.url));
const workerDir = fileURLToPath(
  new URL("../../server/demo-preview/", import.meta.url),
);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sha = /^[a-f0-9]{40}$/i;

async function cloudflare(
  path,
  { method = "GET", body, allowMissing = false } = {},
) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token =
    path.startsWith("builds/") || path.startsWith("access/")
      ? process.env.KONDIS_DEMO_BUILDS_API_TOKEN
      : process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token)
    throw new Error(`Missing Cloudflare credentials for ${path}`);

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    },
  );
  if ((allowMissing && response.status === 404) || response.status === 204)
    return;
  const payload = await response.json().catch(() => undefined);
  if (!response.ok || payload?.success !== true) {
    const details = payload?.errors?.map(({ message }) => message).join(", ");
    throw new Error(
      `Cloudflare ${method} ${path} returned HTTP ${response.status}${details ? `: ${details}` : ""}`,
    );
  }
  return payload.result;
}

// Each Preview is named after its branch, the same Preview that Workers Builds
// creates for the branch. Cloudflare derives its hostname from the name and
// truncates and hashes long names, so read hostnames from the API.
async function workerPreviews() {
  const previews = [];
  for (let page = 1; ; page++) {
    const batch = await cloudflare(
      `workers/workers/${worker}/previews?per_page=100&page=${page}`,
    );
    previews.push(...(batch ?? []));
    if (!batch || batch.length < 100) return previews;
  }
}

function hostnameOf(preview) {
  const url = preview?.urls?.[0];
  return url ? new URL(url).hostname : undefined;
}

async function branchPreview(branch) {
  if (!branch) throw new Error("Expected the pull request head branch");
  return (await workerPreviews()).find((preview) => preview.name === branch);
}

// The Access application stays named after the PR, so it follows a renamed
// branch to its new Preview hostname.
async function accessApp(pr) {
  const name = `Kondis demo preview PR ${pr}`;
  const apps = await cloudflare(`access/apps?${new URLSearchParams({ name })}`);
  const matches = apps.filter((app) => app.name === name);
  if (matches.length > 1 || (matches[0] && matches[0].type !== "self_hosted")) {
    throw new Error(`Unexpected Cloudflare Access application for ${name}`);
  }
  return { name, app: matches[0] };
}

function workerBuildsPath() {
  const tag = process.env.KONDIS_DEMO_PREVIEW_WORKER_TAG;
  if (!/^[a-f0-9]{32}$/i.test(tag ?? "")) {
    throw new Error(
      "KONDIS_DEMO_PREVIEW_WORKER_TAG must be the preview Worker's script tag",
    );
  }
  return `builds/workers/${tag}`;
}

function buildsPath() {
  return `${workerBuildsPath()}/builds`;
}

// Before seeding: the Preview URL from an earlier push, if any.
async function locate(branch) {
  const [preview] = await Promise.all([
    branchPreview(branch),
    cloudflare(buildsPath()),
  ]);
  const hostname = hostnameOf(preview);
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `url=${hostname ? `https://${hostname}` : ""}\n`,
  );
}

// After the build: give the Preview hostname its own Access application, which
// also admits the smoke-test service token. The account-wide Preview
// application covers it until then.
async function writeAccessApp(name, hostname, app) {
  const policies = (process.env.KONDIS_DEMO_PREVIEW_ACCESS_POLICY_IDS || "")
    .split(",")
    .map((id) => id.trim());
  if (!policies.every((id) => uuid.test(id))) {
    throw new Error(
      "Set KONDIS_DEMO_PREVIEW_ACCESS_POLICY_IDS to the reusable viewer and smoke-token policy UUIDs",
    );
  }
  await cloudflare(app ? `access/apps/${app.id}` : "access/apps", {
    method: app ? "PUT" : "POST",
    body: {
      name,
      domain: hostname,
      type: "self_hosted",
      app_launcher_visible: false,
      policies,
    },
  });
}

async function protect(pr, branch) {
  const hostname = hostnameOf(await branchPreview(branch));
  if (!hostname) throw new Error(`No Preview for ${branch} after its build`);
  const { name, app } = await accessApp(pr);
  await writeAccessApp(name, hostname, app);
  await appendFile(process.env.GITHUB_OUTPUT, `url=https://${hostname}\n`);
}

async function makeProductionPublic() {
  const hostname = "demo.kondis.org";
  const name = "Kondis demo";
  const apps = await cloudflare(
    `access/apps?${new URLSearchParams({ domain: hostname })}`,
  );
  const matches = apps.filter(
    (app) =>
      app.domain === hostname || app.self_hosted_domains?.includes(hostname),
  );
  const [app] = matches;
  if (
    matches.length > 1 ||
    (app &&
      (app.type !== "self_hosted" ||
        app.name !== name ||
        app.self_hosted_domains?.some((domain) => domain !== hostname) ||
        app.destinations?.some(
          ({ type, uri }) => type !== "public" || uri !== hostname,
        )))
  ) {
    throw new Error(
      `Expected a dedicated Cloudflare Access application for ${hostname}`,
    );
  }
  await cloudflare(app ? `access/apps/${app.id}` : "access/apps", {
    method: app ? "PUT" : "POST",
    body: {
      name,
      domain: hostname,
      type: "self_hosted",
      app_launcher_visible: false,
      policies: [
        {
          name: "Public demo",
          decision: "bypass",
          include: [{ everyone: {} }],
          precedence: 1,
        },
      ],
    },
  });
}

// Pushes start preview builds automatically. Find the build for this commit
// among the branch's Preview builds and any manually started builds.
async function findBuild(commit, branch) {
  const lists = [cloudflare(buildsPath())];
  const previews = await cloudflare(`${workerBuildsPath()}/previews`);
  for (const preview of previews ?? []) {
    if (
      preview.branch === branch &&
      /^[a-f0-9]{32}$/i.test(preview.preview_id ?? "")
    ) {
      lists.push(
        cloudflare(
          `${workerBuildsPath()}/previews/${preview.preview_id}/builds`,
        ),
      );
    }
  }
  const builds = (await Promise.all(lists))
    .flat()
    .filter(
      (build) =>
        build?.build_trigger_metadata?.commit_hash === commit &&
        uuid.test(build.build_uuid ?? ""),
    )
    .sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)));
  return builds[0]?.build_uuid;
}

async function startBuild(commit, branch) {
  const { build_uuid: id } = await cloudflare(buildsPath(), {
    method: "POST",
    body: { branch, commit_hash: commit },
  });
  if (!uuid.test(id ?? ""))
    throw new Error("Workers Builds did not return a build UUID");
  console.log(`No Workers Build started for ${commit}; queued ${id}`);
  return id;
}

async function waitForBuild(commit, branch) {
  if (!sha.test(commit ?? ""))
    throw new Error("Expected the pull request head commit SHA");
  if (!branch) throw new Error("Expected the pull request head branch");
  const id = await findOrStartBuild({
    find: () => findBuild(commit, branch),
    start: () => startBuild(commit, branch),
    jobStartedAt: process.env.KONDIS_DEMO_JOB_STARTED_AT,
  });
  const path = `builds/builds/${id}`;
  console.log(`Waiting for Workers Build ${id} of ${commit}`);
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const build = await cloudflare(path);
    if (build.build_outcome === "success") {
      if (build.build_trigger_metadata?.commit_hash !== commit) {
        throw new Error(
          `Cloudflare build ${id} completed for a different commit`,
        );
      }
      return;
    }
    if (
      ["failure", "canceled", "cancelled", "skipped"].includes(
        build.build_outcome,
      ) ||
      ["failed", "canceled", "cancelled", "stopped"].includes(build.status)
    ) {
      throw new Error(
        `Cloudflare build ${id} ended with ${build.build_outcome ?? build.status}`,
      );
    }
    await delay(10_000);
  }
  await cloudflare(`${path}/cancel`, { method: "PUT" });
  throw new Error(
    `Cloudflare build ${id} exceeded 30 minutes and was canceled`,
  );
}

async function github(path) {
  const response = await fetch(
    `https://api.github.com/repos/${repository}/${path}`,
    {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok)
    throw new Error(`GitHub ${path} returned HTTP ${response.status}`);
  return response.json();
}

// Resolve the open in-repository PR for this build. The PR number names its
// database and Hyperdrive configuration, so a renamed branch keeps both.
async function pullRequestFor(commit, branch) {
  const inRepository = (pr) =>
    pr.state === "open" && pr.head.repo?.full_name === repository;
  let matches = [];
  if (branch) {
    const owner = repository.split("/")[0];
    matches = (
      await github(
        `pulls?${new URLSearchParams({ state: "open", head: `${owner}:${branch}` })}`,
      )
    ).filter((pr) => inRepository(pr) && pr.head.ref === branch);
  }
  if (matches.length === 0) {
    matches = (await github(`commits/${commit}/pulls`)).filter(
      (pr) => inRepository(pr) && pr.head.sha === commit,
    );
  }
  if (matches.length > 1)
    throw new Error(`Expected at most one open PR for ${branch ?? commit}`);
  return matches[0];
}

// GitHub Actions creates the PR's Hyperdrive configuration right after creating
// its empty database, which can happen after this build starts on a PR's first
// push. The Worker shows a waiting page until seeding finishes.
async function waitForHyperdrive(pr) {
  const deadline = Date.now() + 5 * 60_000;
  for (;;) {
    try {
      return execFileSync(
        "bash",
        ["deployment/demo/bin/hyperdrive.sh", "get-id"],
        {
          cwd: root,
          env: {
            ...process.env,
            KONDIS_HYPERDRIVE_NAME: `kondis-demo-pr-${pr}`,
          },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "inherit"],
        },
      ).trim();
    } catch (error) {
      // hyperdrive.sh exits 3 only when the configuration does not exist yet.
      if (error.status !== 3 || Date.now() > deadline) throw error;
      console.log(
        `Waiting for GitHub Actions to create PR ${pr}'s database and Hyperdrive`,
      );
      await delay(15_000);
    }
  }
}

async function publish() {
  const commit = process.env.WORKERS_CI_COMMIT_SHA;
  if (!sha.test(commit ?? ""))
    throw new Error("Run publish through Cloudflare Workers Builds");

  const branch = process.env.WORKERS_CI_BRANCH;
  if (!branch) throw new Error("Workers Builds did not set WORKERS_CI_BRANCH");
  const pull = await pullRequestFor(commit, branch);
  if (!pull) {
    console.log(
      `No open in-repository PR for ${branch ?? commit}; nothing to preview`,
    );
    return;
  }
  if (pull.head.sha !== commit) {
    console.log(
      `PR ${pull.number} has moved on to ${pull.head.sha}; skipping superseded ${commit}`,
    );
    return;
  }
  const pr = pull.number;
  const hyperdriveId = await waitForHyperdrive(pr);

  execFileSync(
    "git",
    ["submodule", "update", "--init", "--recursive", "--", "test/test-assets"],
    { cwd: root, stdio: "inherit" },
  );
  try {
    await stageDemoMedia();
    execFileSync("pnpm", ["--filter", "@kondis/sdk", "run", "build"], {
      cwd: root,
      stdio: "inherit",
    });
    execFileSync("pnpm", ["--filter", "@kondis/web", "run", "build"], {
      cwd: root,
      env: { ...process.env, KONDIS_DEPLOY_TARGET: "cloudflare" },
      stdio: "inherit",
    });
    const deploy = (hostname) =>
      execFileSync(
        "pnpm",
        ["exec", "cf", "previews", "deploy", "--preview-name", branch],
        {
          cwd: workerDir,
          env: {
            ...process.env,
            KONDIS_HYPERDRIVE_ID: hyperdriveId,
            KONDIS_DEMO_PREVIEW_HOSTNAME: hostname,
          },
          stdio: "inherit",
        },
      );
    // Workers Builds creates the branch's Preview before building. If it has
    // not, the first deploy creates it and serves only 404s until the second
    // deploy knows its hostname.
    let hostname = hostnameOf(await branchPreview(branch));
    if (!hostname) {
      deploy("preview-hostname-pending.invalid");
      hostname = hostnameOf(await branchPreview(branch));
      if (!hostname) throw new Error(`No Preview for ${branch} after deploy`);
    }
    deploy(hostname);
  } finally {
    await cleanStagedDemoMedia();
  }
}

// The Access application records the Preview hostname, so cleanup by hand needs
// only the PR number. A run that failed before it made that application leaves a
// Preview that only the branch name finds. `pr-N` Previews come from before
// Previews used branch names.
async function remove(pr, branch) {
  const { app } = await accessApp(pr);
  const previews = (await workerPreviews()).filter(
    (preview) =>
      preview.name === `pr-${pr}` ||
      (branch && preview.name === branch) ||
      (app && hostnameOf(preview) === app.domain),
  );
  for (const preview of previews) {
    if (!/^[a-f0-9]{32}$/i.test(preview.id ?? "")) continue;
    await cloudflare(`workers/workers/${worker}/previews/${preview.id}`, {
      method: "DELETE",
      allowMissing: true,
    });
  }
  if (app)
    await cloudflare(`access/apps/${app.id}`, {
      method: "DELETE",
      allowMissing: true,
    });
}

const [action, pr, ...rest] = process.argv.slice(2);
if (action === "publish") {
  await publish();
} else if (action === "public-production") {
  await makeProductionPublic();
} else if (!/^[1-9][0-9]*$/.test(pr ?? "")) {
  throw new Error("Expected a positive PR number");
} else if (action === "locate") {
  await locate(rest[0]);
} else if (action === "wait") {
  await waitForBuild(rest[0], rest[1]);
} else if (action === "protect") {
  await protect(pr, rest[0]);
} else if (action === "delete") {
  await remove(pr, rest[0]);
} else {
  throw new Error(
    "Usage: preview.mjs publish | locate PR BRANCH | wait PR COMMIT BRANCH | protect PR BRANCH | public-production | delete PR [BRANCH]",
  );
}
