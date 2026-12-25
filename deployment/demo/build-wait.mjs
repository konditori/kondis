import { setTimeout as delay } from "node:timers/promises";

const startAfter = 3 * 60_000;

// A push that only touches paths outside the Preview path filter starts no
// build, so start one if none has appeared 3 minutes into the job. Cloudflare
// starts its builds on the push, before the job, so the time spent seeding
// counts. Without the job's start time (in Unix seconds), count from now.
export async function findOrStartBuild({
  find,
  start,
  jobStartedAt,
  now = Date.now,
  sleep = delay,
}) {
  const startBy = (Number(jobStartedAt) * 1000 || now()) + startAfter;
  for (;;) {
    // Always look before starting a build, however late it is.
    const id = await find();
    if (id) return id;
    if (now() > startBy) return start();
    await sleep(10_000);
  }
}
