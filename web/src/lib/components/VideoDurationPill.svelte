<script lang="ts">
  import { t } from "#lib/i18n.ts";
  import { formatVideoDuration } from "#lib/video.ts";

  /*
  The mark of a video among photos: a play triangle and the running time, in the tile's bottom-left
  corner. Tiles never get a big play button; playback starts in the viewer.
  */
  let {
    durationMs,
    small = false,
    inline = false,
  }: {
    durationMs: number | null | undefined;
    /** On small thumbnails: tighter, closer to the corner. */
    small?: boolean;
    /** In the flow of a caption, which already sits on the tile's bottom edge. */
    inline?: boolean;
  } = $props();
  const duration = $derived(formatVideoDuration(durationMs));
</script>

<span
  class={[
    "video-duration-pill pointer-events-none flex w-fit items-center gap-1 rounded-full bg-black/62 leading-none font-medium text-white tabular-nums",
    small ? "px-1.5 py-1 text-xs" : "px-2 py-1 text-sm",
    inline
      ? "mb-1.5"
      : small
        ? "absolute bottom-1.5 left-1.5"
        : "absolute bottom-2 left-2",
  ]}
  role="img"
  aria-label={duration
    ? t("video_duration", { duration })
    : t("activity_video")}
  data-testid="video-duration-pill"
>
  <svg
    class={small ? "size-2" : "size-2.5"}
    viewBox="0 0 10 10"
    aria-hidden="true"
    fill="currentColor"
    ><path
      d="M2 1.2v7.6a.6.6 0 0 0 .9.5l6.2-3.8a.6.6 0 0 0 0-1L2.9.7a.6.6 0 0 0-.9.5Z"
    /></svg
  >
  {#if duration}<span aria-hidden="true">{duration}</span>{/if}
</span>
