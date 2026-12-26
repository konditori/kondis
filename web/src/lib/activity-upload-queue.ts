import {
  ActivityUploadStatus as ServerStatus,
  type ActivityUploadDtoOutput,
} from "@kondis/sdk/effect";
import * as Micro from "effect/Micro";

/**
 * Files sent at once. Browsers open six connections to a server over HTTP/1.1, so this leaves two for the rest of the
 * app. The time limit of a file starts when it is sent, so files that wait for their turn do not run out of time.
 */
const PARALLEL_UPLOADS = 4;

// One count for the whole tab: an upload goes on after leaving the page, and more files can be chosen after coming back.
let sending = 0;
let waiting: ((send: boolean) => void)[] = [];

const turn = Micro.promise(
  () =>
    new Promise<boolean>((resolve) => {
      if (sending < PARALLEL_UPLOADS) {
        sending += 1;
        resolve(true);
      } else waiting.push(resolve);
    }),
);

const endTurn = Micro.sync(() => {
  const next = waiting.shift();
  if (next) next(true);
  else sending -= 1;
});

/** Fails the files that wait for their turn, so that none is sent for the next person who signs in. */
export function dropWaitingUploads() {
  const dropped = waiting;
  waiting = [];
  for (const drop of dropped) drop(false);
}

const SUPPORTED_ACTIVITY_EXTENSIONS = [".fit", ".tcx", ".gpx"];

export type ActivityUploadStatus =
  | "queued"
  | "uploading"
  /** The server has the file but has not read it yet. */
  | "processing"
  | "done"
  | "skipped"
  /** The upload failed. */
  | "error"
  /** The server has the file but could not make an activity from it. */
  | "failed";

export type ActivityUploadItem = {
  file: File;
  status: ActivityUploadStatus;
  uploadId?: string;
  activityId?: string;
  activity?: Pick<import("#lib/types.ts").Activity, "id" | "name" | "sport">;
};

export function selectActivityFiles(files: File[]) {
  const acceptedFiles = files.filter((file) =>
    SUPPORTED_ACTIVITY_EXTENSIONS.some((extension) =>
      file.name.toLowerCase().endsWith(extension),
    ),
  );

  return {
    files: acceptedFiles.map(
      (file) => ({ file, status: "queued" }) as ActivityUploadItem,
    ),
    hasRejectedFiles: acceptedFiles.length !== files.length,
  };
}

/** Sends every file that is not on the server yet. */
export function uploadActivityFiles(
  files: ActivityUploadItem[],
  upload: (
    file: File,
  ) => Micro.Micro<Pick<ActivityUploadDtoOutput, "uploadId">, Error>,
) {
  return Micro.gen(function* () {
    const pending = files.filter(
      (item) => item.status === "queued" || item.status === "error",
    );
    yield* Micro.forEach(
      pending,
      (item) =>
        Micro.flatMap(turn, (send) => {
          if (!send) {
            item.status = "error";
            return Micro.void;
          }
          item.status = "uploading";
          return upload(item.file).pipe(
            Micro.match({
              onFailure: () => {
                if (item.status === "uploading") item.status = "error";
              },
              onSuccess: ({ uploadId }) => {
                item.uploadId = uploadId;
                // The event about its activity can be faster than this answer.
                if (item.status === "uploading") item.status = "processing";
              },
            }),
            Micro.ensuring(endTurn),
          );
        }),
      { concurrency: "unbounded", discard: true },
    );
  });
}

const ASK_EVERY_MS = 2_000;
const LOOK_EVERY_MS = 100;
const GIVE_UP_MS = 60_000;

/**
 * Waits until the server has read every uploaded file. Events settle most files at once. Files that fail have no event,
 * and one can be lost, so this also asks. Stops when nothing was settled for a minute, or when `stopped` says so.
 */
export async function waitForProcessing(
  files: ActivityUploadItem[],
  getUpload: (
    uploadId: string,
  ) => Promise<Pick<ActivityUploadDtoOutput, "status" | "activityId">>,
  stopped: () => boolean = () => false,
) {
  let left = Infinity;
  let settledAt = 0;
  let askedAt = Date.now();
  for (;;) {
    const waiting = files.filter(({ status }) => status === "processing");
    if (waiting.length < left) {
      left = waiting.length;
      settledAt = Date.now();
    }
    if (!left || stopped() || Date.now() - settledAt >= GIVE_UP_MS) return;
    if (Date.now() - askedAt >= ASK_EVERY_MS) {
      await Micro.runPromise(
        Micro.forEach(
          waiting,
          (item) =>
            Micro.promise(async () => {
              const upload = await getUpload(item.uploadId!).catch(() => null);
              if (!upload || item.status !== "processing") return;
              item.activityId = upload.activityId ?? undefined;
              if (upload.status === ServerStatus.Parsed) item.status = "done";
              else if (upload.status === ServerStatus.Duplicate)
                item.status = "skipped";
              else if (upload.status === ServerStatus.Failed)
                item.status = "failed";
            }),
          { concurrency: 6, discard: true },
        ),
      );
      askedAt = Date.now();
    } else await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
}
