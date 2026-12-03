import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { cleanStagedDemoMedia, stageDemoMedia } from "./media.mjs";

const worker = "kondis-demo-preview";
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

async function previewHostname(pr) {
  const { subdomain } = await cloudflare("workers/subdomain");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain ?? "")) {
    throw new Error("The Cloudflare account needs a workers.dev subdomain");
  }
  return `pr-${pr}-${worker}.${subdomain}.workers.dev`;
}

async function accessApp(pr, hostname) {
  const name = `Kondis demo preview PR ${pr}`;
  const apps = await cloudflare(`access/apps?${new URLSearchParams({ name })}`);
  const matches = apps.filter((app) => app.name === name);
  if (
    matches.length > 1 ||
    (matches[0] &&
      (matches[0].domain !== hostname || matches[0].type !== "self_hosted"))
  ) {
    throw new Error(`Unexpected Cloudflare Access application for ${name}`);
  }
  return { name, app: matches[0] };
}

function buildsPath() {
  const tag = process.env.KONDIS_DEMO_PREVIEW_WORKER_TAG;
  if (!/^[a-f0-9]{32}$/i.test(tag ?? "")) {
    throw new Error(
      "KONDIS_DEMO_PREVIEW_WORKER_TAG must be the preview Worker's script tag",
    );
  }
  return `builds/workers/${tag}/builds`;
}

async function prepare(pr) {
  const policies = (process.env.KONDIS_DEMO_PREVIEW_ACCESS_POLICY_IDS || "")
    .split(",")
    .map((id) => id.trim());
  if (!policies.every((id) => uuid.test(id))) {
    throw new Error(
      "Set KONDIS_DEMO_PREVIEW_ACCESS_POLICY_IDS to the reusable viewer and smoke-token policy UUIDs",
    );
  }
  const [hostname] = await Promise.all([
    previewHostname(pr),
    cloudflare(buildsPath()),
  ]);
  const { name, app } = await accessApp(pr, hostname);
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
  await appendFile(process.env.GITHUB_OUTPUT, `url=https://${hostname}\n`);
}

async function startBuild(commit) {
  if (!sha.test(commit ?? ""))
    throw new Error("Expected the pull request head commit SHA");
  const { build_uuid: id } = await cloudflare(buildsPath(), {
    method: "POST",
    body: { commit_hash: commit },
  });
  if (!uuid.test(id ?? ""))
    throw new Error("Workers Builds did not return a build UUID");
  const path = `builds/builds/${id}`;
  console.log(`Workers Builds queued commit ${commit} as ${id}`);
  const deadline = Date.now() + 20 * 60_000;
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
    `Cloudflare build ${id} exceeded 20 minutes and was canceled`,
  );
}

async function publish() {
  const commit = process.env.WORKERS_CI_COMMIT_SHA;
  if (!sha.test(commit ?? ""))
    throw new Error("Run publish through Cloudflare Workers Builds");

  // Use GitHub's PR association for this exact revision, rather than a branch
  // slug, so a renamed branch retains the same Preview and isolated database.
  const response = await fetch(
    `https://api.github.com/repos/${repository}/commits/${commit}/pulls`,
    {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok)
    throw new Error(`GitHub PR lookup failed (HTTP ${response.status})`);
  const pulls = await response.json();
  const matches = pulls.filter(
    (pr) =>
      pr.state === "open" &&
      pr.head.sha === commit &&
      pr.head.repo?.full_name === repository,
  );
  if (matches.length !== 1)
    throw new Error(`Expected one open in-repository PR at ${commit}`);
  const pr = matches[0].number;
  const hostname = await previewHostname(pr);
  const hyperdriveId = execFileSync(
    "bash",
    ["deployment/demo/bin/hyperdrive.sh", "get-id"],
    {
      cwd: root,
      env: { ...process.env, KONDIS_HYPERDRIVE_NAME: `kondis-demo-pr-${pr}` },
      encoding: "utf8",
    },
  ).trim();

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
    execFileSync(
      "pnpm",
      ["exec", "cf", "previews", "deploy", "--preview-name", `pr-${pr}`],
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
  } finally {
    await cleanStagedDemoMedia();
  }
}

async function remove(pr) {
  await cloudflare(`workers/workers/${worker}/previews/pr-${pr}`, {
    method: "DELETE",
    allowMissing: true,
  });
  const hostname = await previewHostname(pr);
  const { app } = await accessApp(pr, hostname);
  if (app)
    await cloudflare(`access/apps/${app.id}`, {
      method: "DELETE",
      allowMissing: true,
    });
}

const [action, pr, commit] = process.argv.slice(2);
if (action === "publish") {
  await publish();
} else if (!/^[1-9][0-9]*$/.test(pr ?? "")) {
  throw new Error("Expected a positive PR number");
} else if (action === "prepare") {
  await prepare(pr);
} else if (action === "build") {
  await startBuild(commit);
} else if (action === "delete") {
  await remove(pr);
} else {
  throw new Error(
    "Usage: preview.mjs publish | prepare PR | build PR COMMIT | delete PR",
  );
}
