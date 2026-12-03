<script lang="ts">
  import LiveActivityView from "#lib/components/LiveActivityView.svelte";
  import { t } from "#lib/i18n.ts";
  let { data } = $props();
</script>

<svelte:head><title>{t("live_tracking")} · Kondis</title></svelte:head>

<main class="min-h-screen">
  <a
    class="mx-auto flex w-full max-w-6xl items-center gap-2 px-4 pt-6 text-xl font-semibold md:px-8"
    href="/"
    ><span class="text-2xl leading-none" aria-hidden="true">😰</span>{t(
      "app_name",
    )}</a
  >
  <LiveActivityView
    activity={data.activity}
    endpoint={`/api/v1/live-activities/shared/${data.token}`}
    activityTypes={data.activityTypes}
    unitSystem={data.unitSystem}
  />
</main>
