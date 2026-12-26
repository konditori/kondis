<script lang="ts">
  import ActivityDetailPage from "#lib/components/ActivityDetailPage.svelte";
  import { t } from "#lib/i18n.ts";
  import LiveActivityView from "#lib/components/LiveActivityView.svelte";
  import type { LiveActivity } from "#lib/types.ts";

  let { data } = $props();
  const liveActivity = $derived(data.liveActivity as LiveActivity | undefined);
</script>

<svelte:head><title>{t("activities")} · Kondis</title></svelte:head>

<!-- Opening another activity from this page must not keep the state of this one. -->
{#key (liveActivity ?? data.activity)?.id}
  {#if liveActivity}
    <div>
      <LiveActivityView
        activity={liveActivity}
        endpoint={`/api/v1/live-activities/${liveActivity.id}`}
        activityTypes={data.activityTypes}
        unitSystem={data.unitSystem}
        allowSharing={liveActivity.canShare}
        eventsUrl={data.eventsUrl}
      />
    </div>
  {:else}
    <ActivityDetailPage {data} />
  {/if}
{/key}
