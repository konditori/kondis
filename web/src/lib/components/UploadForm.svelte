<script lang="ts">
  import * as Effect from "effect/Effect";
  import { runRequest } from "#lib/effect.ts";

  import { goto, refreshAll } from "$app/navigation";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import FileDropZone from "#lib/components/FileDropZone.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import {
    ArrowUpRight,
    Check,
    CircleAlert,
    Clock3,
    FileUp,
    ArrowLeft,
    LoaderCircle,
  } from "@lucide/svelte";
  import {
    activityControllerGetById,
    getSdkRequestOptions,
    uploadControllerUploadActivity,
  } from "#lib/api.ts";
  import {
    selectActivityFiles,
    uploadActivityFiles,
    type ActivityUploadItem,
  } from "#lib/activity-upload-queue.ts";
  import { activityName } from "#lib/format.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import type { Activity } from "#lib/types.ts";
  import { t } from "#lib/i18n.ts";

  let { eventsUrl }: { eventsUrl: string } = $props();
  let input = $state<HTMLInputElement>();
  let files = $state<ActivityUploadItem[]>([]);
  let uploadState = $state<"idle" | "uploading" | "done" | "error">("idle");
  let message = $state("");
  let uploadedCount = $state(0);

  function selectFiles(selected: File[]) {
    if (!selected.length || uploadState === "uploading") return;
    const selection = selectActivityFiles(selected);
    files = selection.files;
    if (selection.hasRejectedFiles) {
      uploadState = "error";
      message = t("choose_activity_file");
      return;
    }
    uploadState = "idle";
    message = "";
    uploadedCount = 0;
    void upload();
  }

  type UploadedActivity = Pick<Activity, "id" | "name" | "sport"> & {
    uploadFileName: string;
    skipped: boolean;
  };

  function waitForActivitiesCreated(
    fileNames: string[],
  ): Promise<UploadedActivity[]> {
    return new Promise((resolve, reject) => {
      const remaining = [...fileNames];
      const activities: UploadedActivity[] = [];
      let unsubscribe: (() => void) | undefined;
      const timeout = setTimeout(() => {
        unsubscribe?.();
        reject(new Error(t("processing_taking_long")));
      }, 60_000);
      unsubscribe = subscribeToActivityEvents(
        eventsUrl,
        (event) => {
          if (
            event.type !== "activity.created" &&
            event.type !== "activity.upload.skipped"
          )
            return;
          const fileName =
            event.type === "activity.upload.skipped"
              ? event.uploadFileName
              : event.activity.uploadFileName;
          if (!fileName) return;
          const matchingFileIndex = remaining.indexOf(fileName);
          if (matchingFileIndex === -1) return;
          remaining.splice(matchingFileIndex, 1);
          const activity = {
            ...event.activity,
            uploadFileName: fileName,
            skipped: event.type === "activity.upload.skipped",
          };
          activities.push(activity);
          const item = files.find(
            (candidate) => candidate.file.name === fileName,
          );
          if (item) {
            item.activity = activity;
            if (activity.skipped) item.status = "skipped";
            void refreshActivityTitle(activity);
          }
          if (remaining.length > 0) return;
          clearTimeout(timeout);
          unsubscribe?.();
          resolve(activities);
        },
        () => {},
      );
    });
  }

  async function refreshActivityTitle(activity: UploadedActivity) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const detail = (await runRequest(
          activityControllerGetById(
            { id: activity.id },
            getSdkRequestOptions(),
          ),
        )) as unknown as Activity;
        if (detail.name) {
          const item = files.find(
            (candidate) => candidate.file.name === activity.uploadFileName,
          );
          if (item)
            item.activity = {
              id: detail.id,
              name: detail.name,
              sport: detail.sport,
            };
          return;
        }
      } catch {
        // Keep retrying while the asynchronous activity processing settles.
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async function upload() {
    if (!files.length || uploadState === "uploading" || uploadState === "done")
      return;
    uploadState = "uploading";
    message = "";
    uploadedCount = 0;
    const pendingFiles = files.filter((item) => item.status !== "done");
    const activityCreated = waitForActivitiesCreated(
      pendingFiles.map((item) => item.file.name),
    );
    try {
      const result = await runRequest(
        uploadActivityFiles(files, (file) =>
          uploadControllerUploadActivity(
            { body: { file } },
            getSdkRequestOptions(),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                uploadedCount += 1;
              }),
            ),
          ),
        ),
      );
      await refreshAll();
      uploadState = result.failedCount ? "error" : "done";
      message = result.failedCount
        ? t("activities_upload_failed", {
            uploaded: result.completedCount,
            failed: result.failedCount,
          })
        : result.completedCount === 1
          ? t("activity_uploaded")
          : t("activities_uploaded", { count: result.completedCount });
      if (pendingFiles.length === 1) {
        try {
          const [activity] = await activityCreated;
          await goto(`/activities/${activity.id}`);
        } catch {
          // Keep the completed upload visible if processing takes longer.
        }
      } else {
        void activityCreated.catch(() => {});
      }
    } catch (error) {
      void activityCreated.catch(() => {});
      uploadState = "error";
      message = error instanceof Error ? error.message : t("upload_failed");
    }
  }
</script>

<PageHeader
  title={t("upload_activity_file")}
  description={t("upload_activity_description")}
>
  {#snippet lead()}
    <a
      class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
      href="/upload"><ArrowLeft size={16} /> {t("upload_activity")}</a
    >
  {/snippet}
</PageHeader>

<div class="grid gap-4">
  <FileDropZone
    icon={FileUp}
    title={t("drop_activity_files")}
    hint={t("click_to_browse")}
    formats=".fit, .tcx, or .gpx"
    disabled={uploadState === "uploading"}
    onbrowse={() => input?.click()}
    ondropfiles={selectFiles}
  />
  <input
    bind:this={input}
    class="sr-only"
    type="file"
    accept=".fit,.tcx,.gpx"
    multiple
    disabled={uploadState === "uploading"}
    onchange={(event) =>
      selectFiles(Array.from(event.currentTarget.files ?? []))}
  />

  {#if files.length}
    <LayerCard class="divide-y divide-kumo-hairline">
      {#each files as item, index (index)}
        <div
          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3"
        >
          <span class="grid min-w-0 gap-0.5">
            <span class="truncate text-base font-medium">{item.file.name}</span>
            <span
              class="flex flex-wrap items-center gap-x-3 text-base text-kumo-subtle"
            >
              {(item.file.size / 1024).toFixed(0)} KB
              {#if item.activity}<a
                  class="inline-flex items-center gap-1 font-medium text-kumo-link hover:underline"
                  href={`/activities/${item.activity.id}`}
                  >{activityName(item.activity)} <ArrowUpRight size={14} /></a
                >{/if}
            </span>
          </span>
          {#if item.status === "queued"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-subtle"
              ><Clock3 size={16} /> {t("upload_queued")}</span
            >{:else if item.status === "uploading"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-default"
              ><LoaderCircle class="animate-spin" size={16} />
              {t("uploading_activity")}</span
            >{:else if item.status === "done"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-success"
              ><Check size={16} /> {t("done")}</span
            >{:else if item.status === "skipped"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-subtle"
              ><CircleAlert size={16} /> {t("upload_skipped")}</span
            >{:else}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-danger"
              ><CircleAlert size={16} /> {t("upload_failed")}</span
            >{/if}
        </div>
      {/each}
    </LayerCard>
    {#if uploadState === "uploading"}<p class="text-base text-kumo-subtle">
        {t("activities_upload_progress", {
          uploaded: uploadedCount,
          total: files.length,
        })}
      </p>{/if}
  {/if}
  {#if message}<p
      class={[
        "text-base",
        uploadState === "error"
          ? "text-kumo-danger"
          : uploadState === "done"
            ? "font-medium text-kumo-success"
            : "text-kumo-subtle",
      ]}
    >
      {message}
    </p>{/if}
</div>
