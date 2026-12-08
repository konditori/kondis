<script lang="ts">
  import { goto } from "$app/navigation";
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
      <label class="grid gap-1.5" for="strength-lift">
        <span class="text-base font-medium text-kumo-subtle"
          >{t("strength_lift")}</span
        >
        <select
          id="strength-lift"
          class="h-9 min-w-40 rounded-lg bg-kumo-control px-3 text-base font-medium text-kumo-default shadow-xs ring ring-kumo-line outline-none focus:ring-2 focus:ring-kumo-focus"
          value={data.detail.exercise.id}
          onchange={(event) =>
            void goto(`/best-efforts/strength/${event.currentTarget.value}`)}
        >
          {#each lifts as lift (lift.id)}
            <option value={lift.id}>{lift.name}</option>
          {/each}
        </select>
      </label>
    {/snippet}
  </PageHeader>

  <ExerciseProgress
    detail={data.detail}
    unitSystem={data.unitSystem}
    bar={data.bar}
  />
</div>
