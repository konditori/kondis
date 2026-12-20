<script lang="ts">
  import { Film, X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { t } from "#lib/i18n.ts";
  import { percent } from "#lib/video-upload.ts";
  import { videoUploads, type PendingVideo } from "#lib/video-upload.svelte.ts";

  /*
  The owner's videos on their way into the activity: one tile each while the file uploads and the
  server converts it, filling along its bottom edge. A ready video leaves its tile for the gallery.
  */
  let { videos }: { videos: PendingVideo[] } = $props();

  /** How far the tile's bar is filled, 0 to 1, or null while the server gives no figure. */
  function share(video: PendingVideo): number | null {
    if (video.phase === "uploading")
      return video.size > 0 ? Math.min(1, video.sent / video.size) : 0;
    if (video.phase === "processing") return video.progress;
    return null;
  }

  function status(video: PendingVideo): string {
    const progress = share(video);
    if (video.phase === "failed") return video.error;
    if (video.phase === "uploading")
      return t("uploading_video", { percent: percent(progress ?? 0) });
    return progress === null
      ? t("processing_video")
      : t("processing_video_progress", { percent: percent(progress) });
  }

  // Screen readers hear each step once, not every percent.
  function announcement(video: PendingVideo): string {
    if (video.phase === "failed") return video.error;
    if (video.phase === "processing") return t("processing_video");
    return "";
  }
</script>

{#if videos.length > 0}
  <ul
    class="mt-6 grid gap-3 sm:grid-cols-2"
    aria-label={t("photos_and_videos")}
  >
    {#each videos as video (video.key)}
      {@const progress = share(video)}
      {@const failed = video.phase === "failed"}
      <li
        class={[
          "pending-video relative flex min-h-32 flex-col justify-between gap-3 overflow-hidden rounded-lg p-4 ring",
          failed
            ? "bg-kumo-danger-tint text-kumo-danger ring-kumo-line"
            : "bg-kumo-fill ring-kumo-line",
        ]}
        data-testid="pending-video"
        data-phase={video.phase}
      >
        <div class="flex items-start gap-3">
          <span
            class={[
              "mt-0.5 flex shrink-0",
              failed ? "text-kumo-danger" : "text-kumo-subtle",
            ]}
            aria-hidden="true"><Film size={20} strokeWidth={1.75} /></span
          >
          <p class="min-w-0 flex-1 truncate text-base font-medium">
            {video.name}
          </p>
          {#if video.phase === "uploading"}
            <Button
              shape="square"
              variant="ghost"
              class="-mt-1.5 -mr-1.5 size-8"
              icon={X}
              aria-label={t("cancel_video_upload")}
              onclick={() => void videoUploads.cancel(video.key)}
              data-testid="pending-video-cancel"
            />
          {/if}
        </div>
        <div class="flex items-end justify-between gap-3">
          <p
            class={[
              "text-base tabular-nums",
              failed ? "text-kumo-danger" : "text-kumo-subtle",
            ]}
            aria-hidden="true"
          >
            {status(video)}
          </p>
          {#if failed}
            <Button
              variant="secondary"
              size="sm"
              onclick={() => void videoUploads.cancel(video.key)}
              data-testid="pending-video-remove">{t("remove_video")}</Button
            >
          {/if}
        </div>
        <p class="sr-only" role="status">{announcement(video)}</p>
        {#if !failed}
          <div
            class="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden bg-kumo-line"
            role="progressbar"
            aria-label={status(video)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress === null ? undefined : percent(progress)}
          >
            {#if progress === null}
              <div class="pending-video-shimmer h-full w-1/3 bg-signal"></div>
            {:else}
              <div
                class="h-full bg-signal transition-[width] duration-300 ease-out motion-reduce:transition-none"
                style:width={`${progress * 100}%`}
              ></div>
            {/if}
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .pending-video-shimmer {
    animation: pending-video-shimmer 1.4s ease-in-out infinite;
  }
  @keyframes pending-video-shimmer {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(300%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pending-video-shimmer {
      width: 100%;
      animation: none;
      opacity: 0.45;
    }
  }
</style>
