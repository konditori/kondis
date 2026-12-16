<script lang="ts">
  import { goto } from "$app/navigation";
  import { Select } from "kumo-svelte/components/select";
  import BestEffortTabs from "#lib/components/BestEffortTabs.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import ExerciseProgress from "#lib/components/strength/ExerciseProgress.svelte";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  /* A lift with no record yet is not in the picker, so add it to keep the picker showing it. */
  const lifts = $derived(
    data.lifts.some(({ id }) => id === data.detail.exercise.id)
      ? data.lifts
      : [
          ...data.lifts,
          { id: data.detail.exercise.id, name: data.detail.exercise.name },
        ],
  );
</script>

<svelte:head
  ><title>{data.detail.exercise.name} · {t("best_efforts")} · Kondis</title
  ></svelte:head
>

<div class="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("best_efforts")}
    description={t("strength_best_efforts_description")}
  >
    {#snippet lead()}<BestEffortTabs current="strength" />{/snippet}
    {#snippet actions()}
      <div class="grid gap-1.5">
        <label
          id="strength-lift-label"
          class="text-base font-medium text-kumo-subtle"
          for="strength-lift">{t("strength_lift")}</label
        >
        <Select
          id="strength-lift"
          class="min-w-40 font-medium"
          aria-labelledby="strength-lift-label"
          items={lifts.map(({ id, name }) => ({ value: id, label: name }))}
          value={data.detail.exercise.id}
          onValueChange={(id) => void goto(`/best-efforts/strength/${id}`)}
        />
      </div>
    {/snippet}
  </PageHeader>

  <ExerciseProgress
    detail={data.detail}
    unitSystem={data.unitSystem}
    bar={data.bar}
  />
</div>
