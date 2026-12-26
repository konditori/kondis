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
  "queued" | "uploading" | "done" | "skipped" | "error";

export type ActivityUploadItem = {
  file: File;
  status: ActivityUploadStatus;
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

export function uploadActivityFiles(
  files: ActivityUploadItem[],
  upload: (file: File) => Micro.Micro<unknown, Error>,
) {
  return Micro.gen(function* () {
    const pending = files.filter(
      (item) => item.status !== "done" && item.status !== "skipped",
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
                item.status = "error";
              },
              onSuccess: () => {
                item.status = "done";
              },
            }),
            Micro.ensuring(endTurn),
          );
        }),
      { concurrency: "unbounded", discard: true },
    );
    return {
      completedCount: files.filter(
        (item) => item.status === "done" || item.status === "skipped",
      ).length,
      failedCount: files.filter((item) => item.status === "error").length,
    };
  });
}
