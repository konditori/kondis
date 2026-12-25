import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readCgroup(file, parse) {
  try {
    return parse(readFileSync(join('/sys/fs/cgroup', file), 'utf8').trim());
  } catch {
    return undefined;
  }
}

// The container's memory limit in bytes, or Infinity.
export function memoryLimit(read = readCgroup) {
  const limit = read('memory.max', (value) => (value === 'max' ? Infinity : Number(value)))
    ?? read('memory/memory.limit_in_bytes', Number);
  // cgroup v1 reports "no limit" as a number close to 2^63.
  return limit && limit < 2 ** 60 ? limit : Infinity;
}

// Left alone, V8 lets a workerd process grow to 500 to 700 MiB, most of it garbage, and with little memory the
// kernel kills the process first. These options make V8 collect sooner, for about 15% more CPU time, so they are
// used only when there is less than 1 GiB for each process. `limit` is the container's and `total` the computer's
// memory. workerd advises against V8 options and refuses to start with one that its V8 doesn't know, so
// server/scripts/workerd-memory.spec.ts starts the pinned version with these.
export function v8Flags({ limit, total, processes }) {
  return Math.min(limit, total) / processes < 1024 ** 3 ? ['--max-semi-space-size=4', '--memory-saver-mode'] : [];
}
