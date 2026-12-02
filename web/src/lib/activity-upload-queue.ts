import * as Effect from "effect/Effect";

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
  upload: (file: File) => Effect.Effect<unknown, Error>,
) {
  return Effect.gen(function* () {
    const pending = files.filter(
      (item) => item.status !== "done" && item.status !== "skipped",
    );
    yield* Effect.forEach(
      pending,
      (item) => {
        item.status = "uploading";
        return upload(item.file).pipe(
          Effect.match({
            onFailure: () => {
              item.status = "error";
            },
            onSuccess: () => {
              item.status = "done";
            },
          }),
        );
      },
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
