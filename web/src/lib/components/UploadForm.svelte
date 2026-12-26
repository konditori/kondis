<script lang="ts">
  import * as Micro from "effect/Micro";
  import { runRequest } from "#lib/effect.ts";

  import { goto, refreshAll } from "$app/navigation";
  import { onMount } from "svelte";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import FileDropZone from "#lib/components/FileDropZone.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import {
    ArrowUpRight,
    Check,
    CircleAlert,
    Clock3,
    FileUp,
    LoaderCircle,
  } from "@lucide/svelte";
  import {
    getSdkRequestOptions,
    uploadControllerUploadActivity,
  } from "#lib/api.ts";
  import { uploadControllerGetUpload } from "@kondis/sdk/effect";
  import {
    selectActivityFiles,
    uploadActivityFiles,
    uploadedFile,
    waitForProcessing,
    type ActivityUploadItem,
    type ActivityUploadStatus,
  } from "#lib/activity-upload-queue.ts";
  import { activityName } from "#lib/format.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { t } from "#lib/i18n.ts";

  let { eventsUrl, userId }: { eventsUrl: string; userId?: string } = $props();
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

  let left = false;
  onMount(() => {
    const unsubscribe = subscribeToActivityEvents(
      eventsUrl,
      (event) => {
        if (
          event.type !== "activity.created" &&
          event.type !== "activity.upload.skipped"
        )
          return;
        const skipped = event.type === "activity.upload.skipped";
        const fileName = skipped
          ? event.uploadFileName
          : event.activity.uploadFileName;
        const item = uploadedFile(files, fileName, event.activity.id);
        if (!item) return;
        item.activity = event.activity;
        item.activityId = event.activity.id;
        item.status = skipped ? "skipped" : "done";
      },
      () => {},
    );
    return () => {
      left = true;
      unsubscribe();
    };
  });

  async function upload() {
    if (!files.length || uploadState === "uploading" || uploadState === "done")
      return;
    uploadState = "uploading";
    message = "";
    uploadedCount = 0;
    const batch = files;
    // Another tab can sign in as someone else while files wait. The server refuses them then.
    const headers = userId ? { "x-kondis-user": userId } : undefined;
    const stopped = () => left || files !== batch;
    try {
      await runRequest(
        uploadActivityFiles(batch, (file) =>
          uploadControllerUploadActivity(
            { body: { file } },
            { ...getSdkRequestOptions(), headers },
          ).pipe(
            Micro.tap(() =>
              Micro.sync(() => {
                uploadedCount += 1;
              }),
            ),
          ),
        ),
      );
      await refreshAll();
      // More files can be chosen while the server reads these.
      uploadState = "idle";
      await waitForProcessing(
        batch,
        (uploadId) =>
          runRequest(
            uploadControllerGetUpload({ uploadId }, getSdkRequestOptions()),
          ),
        stopped,
      );
      if (stopped()) return;
      const count = (...statuses: ActivityUploadStatus[]) =>
        batch.filter(({ status }) => statuses.includes(status)).length;
      const uploaded = count("done", "skipped");
      const failed = count("error", "failed");
      if (failed) {
        uploadState = "error";
        message = t("activities_upload_failed", { uploaded, failed });
      } else if (uploaded < batch.length) {
        message = t("processing_taking_long");
      } else {
        uploadState = "done";
        message =
          uploaded === 1
            ? t("activity_uploaded")
            : t("activities_uploaded", { count: uploaded });
      }
      if (batch.length === 1 && batch[0].activityId)
        await goto(`/activities/${batch[0].activityId}`);
    } catch (error) {
      uploadState = "error";
      message = error instanceof Error ? error.message : t("upload_failed");
    }
  }
</script>

<PageHeader
  title={t("upload_activity_file")}
  description={t("upload_activity_description")}
/>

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
            >{:else if item.status === "processing"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-default"
              ><LoaderCircle class="animate-spin" size={16} />
              {t("upload_processing")}</span
            >{:else if item.status === "done"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-success"
              ><Check size={16} /> {t("done")}</span
            >{:else if item.status === "skipped"}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-subtle"
              ><CircleAlert size={16} /> {t("upload_skipped")}</span
            >{:else}<span
              class="inline-flex items-center gap-1.5 text-base text-kumo-danger"
              ><CircleAlert size={16} />
              {item.status === "failed"
                ? t("upload_not_processed")
                : t("upload_failed")}</span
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
