<script lang="ts">
  import { CloudOff, Dumbbell } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import BestEffortTabs from "#lib/components/BestEffortTabs.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
</script>

<svelte:head><title>{t("best_efforts")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader title={t("best_efforts")}>
    {#snippet lead()}<BestEffortTabs current="strength" />{/snippet}
  </PageHeader>
  {#if data.unavailable}
    <Banner
      variant="alert"
      icon={CloudOff}
      title={t("server_unavailable")}
      description={t("could_not_load_best_efforts")}
    />
  {:else}
    <LayerCard>
      <Empty
        title={t("strength_no_lifts")}
        description={t("strength_no_lifts_description")}
      >
        {#snippet icon()}<Dumbbell size={28} strokeWidth={1.5} />{/snippet}
      </Empty>
    </LayerCard>
  {/if}
</div>
