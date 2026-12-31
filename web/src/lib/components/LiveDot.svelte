<script lang="ts">
  import { t } from "#lib/i18n.ts";

  /* The dot at the corner of an avatar or sport icon while someone is recording. It fades in and out, and
     turns grey and still when they pause. The parent must be `relative`. */
  let { paused }: { paused: boolean } = $props();
</script>

<span
  class={[
    "absolute -top-0.5 -right-0.5 size-3 rounded-full ring-2 ring-kumo-base",
    paused ? "bg-kumo-interact" : "live-activity-dot bg-kumo-danger",
  ]}
  aria-label={t("live_recording")}
  role="img"
></span>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .live-activity-dot {
      animation: live-dot-fade 4s ease-in-out infinite;
    }
  }

  @keyframes live-dot-fade {
    50% {
      opacity: 0.3;
    }
  }
</style>
