import type { TakeoutImportStatusDtoOutput } from "@kondis/sdk";
import type { TranslationKey } from "#lib/i18n.ts";

// The SDK's numbered status enum changes name whenever the spec gains another
// status enum, so this module works with the plain string values instead.
export type TakeoutStatus = `${TakeoutImportStatusDtoOutput["status"]}`;
export type TakeoutImport = Omit<TakeoutImportStatusDtoOutput, "status"> & {
  status: TakeoutStatus;
};
export type StepState = "done" | "active" | "pending";

/**
 * The four things that happen to a takeout, in order, with each one's share
 * of the overall bar. Uploading dominates: the bar says so.
 */
export const TAKEOUT_STEPS = [
  { key: "upload", label: "takeout_step_upload", start: 0, share: 40 },
  { key: "check", label: "takeout_step_check", start: 40, share: 5 },
  { key: "unpack", label: "takeout_step_unpack", start: 45, share: 25 },
  { key: "import", label: "takeout_step_import", start: 70, share: 30 },
] as const satisfies readonly {
  key: string;
  label: TranslationKey;
  start: number;
  share: number;
}[];
export type TakeoutStepKey = (typeof TAKEOUT_STEPS)[number]["key"];

export const FINISHED_STATUSES: readonly TakeoutStatus[] = [
  "completed",
  "failed",
  "cancelled",
];
export const isFinished = (status: TakeoutStatus) =>
  FINISHED_STATUSES.includes(status);

const ratio = (part: number, whole: number | null) =>
  whole === null || whole <= 0 ? 0 : Math.min(1, Math.max(0, part / whole));

/** The step the server is on, or null once the import has finished. */
export function activeStep(status: TakeoutStatus): TakeoutStepKey | null {
  switch (status) {
    case "receiving":
      return "upload";
    case "scanning":
      return "check";
    case "uploading":
      return "unpack";
    case "processing":
      return "import";
    default:
      return null;
  }
}

/**
 * How far each step has come, 0 to 1. `sent` is what this browser has sent,
 * which runs ahead of what the server has confirmed.
 */
export function stepProgress(
  item: TakeoutImport,
  sent = item.archive?.received ?? 0,
): Record<TakeoutStepKey, number> {
  const size = item.archive?.size ?? 0;
  const past = item.status !== "receiving";
  return {
    upload: past ? 1 : ratio(Math.max(sent, item.archive?.received ?? 0), size),
    check: past && item.status !== "scanning" ? 1 : 0,
    unpack:
      item.status === "processing" || item.status === "completed"
        ? 1
        : ratio(item.uploaded, item.total),
    import: item.status === "completed" ? 1 : ratio(item.processed, item.total),
  };
}

export function stepStates(
  item: TakeoutImport,
): Record<TakeoutStepKey, StepState> {
  const current = activeStep(item.status);
  const index = TAKEOUT_STEPS.findIndex((step) => step.key === current);
  const states = {} as Record<TakeoutStepKey, StepState>;
  for (const [position, step] of TAKEOUT_STEPS.entries()) {
    if (item.status === "completed") states[step.key] = "done";
    else if (index === -1) states[step.key] = "pending";
    else
      states[step.key] =
        position < index ? "done" : position === index ? "active" : "pending";
  }
  // Activities finish importing while others are still being unpacked.
  if (item.status === "uploading" && item.processed > 0)
    states.import = "active";
  return states;
}

/** The overall percent, 0 to 100, from each step's share of the bar. */
export function overallPercent(item: TakeoutImport, sent?: number): number {
  if (item.status === "completed") return 100;
  const progress = stepProgress(item, sent);
  const total = TAKEOUT_STEPS.reduce(
    (sum, step) => sum + step.share * progress[step.key],
    0,
  );
  return Math.min(99, Math.floor(total));
}

/** Which recent import to show when the page opens, if any. */
export function importToShow(
  imports: readonly TakeoutImport[],
  now = Date.now(),
): TakeoutImport | undefined {
  const [newest] = imports;
  if (!newest?.archive) return undefined;
  if (!isFinished(newest.status)) return newest;
  return now - Date.parse(newest.updatedAt) < 60 * 60 * 1000
    ? newest
    : undefined;
}

/** Whether a picked file is the one a stalled upload started with. */
export const matchesArchive = (
  file: Pick<File, "name" | "size">,
  archive: NonNullable<TakeoutImport["archive"]>,
) => file.name === archive.name && file.size === archive.size;

/** The byte range of the next chunk to send. */
export function nextChunk(
  archive: NonNullable<TakeoutImport["archive"]>,
): { start: number; end: number } | null {
  if (archive.received >= archive.size) return null;
  return {
    start: archive.received,
    end: Math.min(archive.size, archive.received + archive.chunkSize),
  };
}

const units = ["B", "KB", "MB", "GB", "TB"];

/** Bytes for people: 54 MB, 1.2 GB. Decimal units, as file managers show them. */
export function formatBytes(bytes: number, locale = "en"): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit >= 3 && value < 10 ? 1 : 0;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${units[unit]}`;
}

/** m:ss, or h:mm:ss past an hour. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${minutes}:${rest}`;
}

/**
 * A smoothed transfer rate in bytes per second. Each sample at least half a
 * second after the last one moves the estimate a fifth of the way.
 */
export class RateMeter {
  rate: number | null = null;
  private sample = { at: 0, bytes: 0 };

  reset(bytes: number, at = performance.now()) {
    this.rate = null;
    this.sample = { at, bytes };
  }

  record(bytes: number, at = performance.now()): number | null {
    const seconds = (at - this.sample.at) / 1000;
    if (seconds >= 0.5) {
      const measured = Math.max(0, (bytes - this.sample.bytes) / seconds);
      this.rate =
        this.rate === null ? measured : this.rate * 0.8 + measured * 0.2;
      this.sample = { at, bytes };
    }
    return this.rate;
  }
}
