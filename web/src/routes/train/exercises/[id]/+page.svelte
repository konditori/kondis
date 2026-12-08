<script lang="ts">
  import PageHeader from "#lib/components/PageHeader.svelte";
  import ExerciseProgress from "#lib/components/strength/ExerciseProgress.svelte";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
</script>

<svelte:head><title>{data.detail.exercise.name} · Kondis</title></svelte:head>
<div class="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader title={data.detail.exercise.name}>
    {#snippet lead()}
      <a class="text-sm text-kumo-link" href="/train/exercises"
        >‹ {t("strength_exercises")}</a
      >
    {/snippet}
  </PageHeader>
  <ExerciseProgress
    detail={data.detail}
    unitSystem={data.unitSystem}
    bar={data.bar}
  />
</div>
