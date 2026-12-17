import { capabilitiesControllerGet } from "@kondis/sdk/effect";
import { API_BASE, getSdkRequestOptions } from "#lib/api.ts";
import { fetchResponse, runRequest } from "#lib/effect.ts";
import { t } from "#lib/i18n.ts";
import {
  RateMeter,
  formatBytes,
  importToShow,
  isFinished,
  matchesArchive,
  nextChunk,
  type TakeoutImport,
} from "#lib/takeout/progress.ts";

/** Where a takeout comes from. Each source has its own import endpoints on the server. */
export type TakeoutSource = "strava" | "kondis";

const CHOOSE_ZIP = {
  strava: "strava_choose_zip",
  kondis: "kondis_choose_zip",
} as const satisfies Record<TakeoutSource, string>;
const MAX_RETRY_DELAY_MS = 30_000;

/** A failure worth sending the same chunk again for: the network, or a server that is briefly unwell. */
class TransientError extends Error {}
/** The server holds a different offset than this browser thought. */
class OffsetConflict extends Error {}
/**
 * A firewall in front of the server (Cloudflare's WAF) refused the chunk with its own
 * HTML page. Compressed bytes can match an attack signature by chance; a few more tries
 * cover a passing rule, and the Ray ID lets an administrator find the rule that fired.
 */
class FirewallBlock extends TransientError {
  constructor(readonly ray: string | null) {
    super("Blocked by a firewall");
  }
}
const MAX_FIREWALL_ATTEMPTS = 3;

async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await runRequest(
    fetchResponse(fetch, path, { ...init, credentials: "same-origin" }),
  );
  if (!response.ok) throw new Error(await errorMessage(response));
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function errorMessage(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // A proxy's HTML page says nothing useful; the status does.
  }
  return t("strava_import_failed");
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/**
 * The takeout import of one source this browser shows: it sends the archive in
 * chunks and then follows the server's progress. It lives outside the page, so
 * the upload carries on while the user moves around the app.
 */
class TakeoutUpload {
  private readonly imports: string;

  current = $state<TakeoutImport>();
  /** Bytes this browser has sent, ahead of what the server has confirmed. */
  sent = $state(0);
  rate = $state<number | null>(null);
  uploading = $state(false);
  retrying = $state(false);
  error = $state("");
  limit = $state<number>();
  loaded = $state(false);

  private file: File | undefined;
  private transfer: AbortController | undefined;
  private meter = new RateMeter();
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private pollDelay = 1_000;
  private watchers = 0;
  private dismissed = new Set<string>();

  constructor(readonly source: TakeoutSource) {
    this.imports = `${API_BASE}/upload/${source}/imports`;
  }

  /** Whether the shown import is an upload that stopped and needs its file again. */
  get stalled() {
    return Boolean(
      this.current?.status === "receiving" &&
      !this.uploading &&
      this.current.archive,
    );
  }

  async load() {
    try {
      const [{ imports }, capabilities] = await Promise.all([
        json<{ imports: TakeoutImport[] }>(this.imports),
        this.limit === undefined
          ? runRequest(capabilitiesControllerGet(getSdkRequestOptions()))
          : Promise.resolve(undefined),
      ]);
      if (capabilities)
        this.limit = capabilities.uploads.limits.takeoutArchiveBytes;
      // An import the user put aside stays aside.
      if (!this.uploading)
        this.current = importToShow(
          imports.filter((item) => !this.dismissed.has(item.importId)),
        );
      this.error = "";
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.loaded = true;
      this.schedulePoll();
    }
  }

  /** Start importing a picked file, or continue the stalled upload it belongs to. */
  async choose(file: File) {
    if (this.uploading) return;
    this.error = "";
    if (!file.name.toLowerCase().endsWith(".zip")) {
      this.error = t(CHOOSE_ZIP[this.source]);
      return;
    }
    if (this.limit !== undefined && file.size > this.limit) {
      this.error = t("takeout_too_large", { size: formatBytes(this.limit) });
      return;
    }
    const stalled = this.stalled ? this.current : undefined;
    if (stalled?.archive && !matchesArchive(file, stalled.archive)) {
      this.error = t("takeout_wrong_file", { name: stalled.archive.name });
      return;
    }
    try {
      this.current =
        stalled ??
        (await json<TakeoutImport>(this.imports, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: file.name, size: file.size }),
        }));
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return;
    }
    this.file = file;
    void this.upload();
  }

  async stop() {
    const id = this.current?.importId;
    this.transfer?.abort(new DOMException("Stopped", "AbortError"));
    if (!id) return;
    try {
      await json(`${this.imports}/${id}/cancel`, { method: "POST" });
      await this.refresh();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  /** Put a finished import aside to start another. */
  dismiss() {
    if (this.current && !isFinished(this.current.status) && !this.stalled)
      return;
    if (this.current) this.dismissed.add(this.current.importId);
    this.current = undefined;
    this.error = "";
  }

  /** Follow the server while a page shows the import. */
  watch() {
    this.watchers += 1;
    void this.load();
    return () => {
      this.watchers -= 1;
      if (this.watchers === 0) clearTimeout(this.pollTimer);
    };
  }

  private async upload() {
    const file = this.file;
    let item = this.current;
    if (!file || !item?.archive) return;
    const transfer = new AbortController();
    this.transfer = transfer;
    this.uploading = true;
    this.sent = item.archive.received;
    this.meter.reset(this.sent);
    this.rate = null;
    let failures = 0;
    let blocks = 0;
    try {
      while (item.status === "receiving" && item.archive) {
        const chunk = nextChunk(item.archive);
        if (!chunk) break;
        try {
          item = await this.sendChunk(
            item.importId,
            file,
            chunk,
            transfer.signal,
          );
          failures = 0;
          blocks = 0;
          this.retrying = false;
        } catch (error) {
          if (transfer.signal.aborted) throw error;
          if (error instanceof OffsetConflict) {
            item = await json<TakeoutImport>(
              `${this.imports}/${item.importId}`,
            );
            continue;
          }
          if (!(error instanceof TransientError)) throw error;
          if (
            error instanceof FirewallBlock &&
            ++blocks >= MAX_FIREWALL_ATTEMPTS
          )
            throw new Error(
              error.ray
                ? t("takeout_blocked_ray", { ray: error.ray })
                : t("takeout_blocked", { path: this.imports }),
            );
          this.retrying = true;
          await pause(
            Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** failures),
            transfer.signal,
          );
          failures += 1;
          // After a few attempts, ask where the server is instead of guessing.
          if (failures % 3 === 0)
            item = await json<TakeoutImport>(
              `${this.imports}/${item.importId}`,
            ).catch(() => item!);
        }
        this.current = item;
      }
      this.current = item;
      this.file = undefined;
    } catch (error) {
      if (!transfer.signal.aborted)
        this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.uploading = false;
      this.retrying = false;
      this.transfer = undefined;
      this.pollDelay = 1_000;
      this.schedulePoll();
    }
  }

  private sendChunk(
    importId: string,
    file: File,
    { start, end }: { start: number; end: number },
    signal: AbortSignal,
  ) {
    return new Promise<TakeoutImport>((resolve, reject) => {
      signal.throwIfAborted();
      const request = new XMLHttpRequest();
      const abort = () => request.abort();
      signal.addEventListener("abort", abort, { once: true });
      request.open(
        "PUT",
        `${this.imports}/${importId}/archive?offset=${start}`,
      );
      request.setRequestHeader("content-type", "application/octet-stream");
      request.responseType = "text";
      request.upload.onprogress = (event) => this.record(start + event.loaded);
      request.onloadend = () => signal.removeEventListener("abort", abort);
      request.onload = () => {
        const text = String(request.response ?? "");
        let body: (TakeoutImport & { message?: string }) | null = null;
        try {
          body = JSON.parse(text) as TakeoutImport & { message?: string };
        } catch {
          // A proxy or firewall answered with a page of its own.
        }
        if (request.status === 200 && body?.importId) {
          this.record(body.archive?.received ?? end);
          resolve(body);
        } else if (request.status === 409) reject(new OffsetConflict());
        else if (request.status === 403 && text.trimStart().startsWith("<"))
          reject(new FirewallBlock(request.getResponseHeader("cf-ray")));
        else if (
          request.status === 429 ||
          request.status >= 500 ||
          request.status === 0
        )
          reject(new TransientError());
        else reject(new Error(body?.message ?? t("strava_import_failed")));
      };
      request.onerror = () => reject(new TransientError());
      request.onabort = () => reject(signal.reason);
      request.send(file.slice(start, end));
    });
  }

  private record(bytes: number) {
    this.sent = Math.max(this.sent, bytes);
    this.rate = this.meter.record(this.sent);
  }

  private async refresh() {
    const id = this.current?.importId;
    if (!id) return;
    const previous = this.current;
    const next = await json<TakeoutImport>(`${this.imports}/${id}`);
    if (this.current?.importId !== id) return;
    this.current = next;
    const moved =
      previous?.status !== next.status ||
      previous.uploaded !== next.uploaded ||
      previous.processed !== next.processed;
    this.pollDelay = moved ? 1_000 : Math.min(5_000, this.pollDelay + 1_000);
  }

  private schedulePoll() {
    clearTimeout(this.pollTimer);
    const item = this.current;
    if (
      this.watchers === 0 ||
      this.uploading ||
      !item ||
      isFinished(item.status) ||
      item.status === "receiving"
    )
      return;
    this.pollTimer = setTimeout(() => {
      void this.refresh()
        .catch(() => {
          this.pollDelay = 5_000;
        })
        .finally(() => this.schedulePoll());
    }, this.pollDelay);
  }
}

export const takeoutUploads: Record<TakeoutSource, TakeoutUpload> = {
  strava: new TakeoutUpload("strava"),
  kondis: new TakeoutUpload("kondis"),
};
