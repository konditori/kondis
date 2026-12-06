<script lang="ts">
  import {
    strengthControllerEditFinished,
    Type8,
    Type9,
  } from "@kondis/sdk/effect";
  import { goto } from "$app/navigation";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";
  import { positionAfter, uuid } from "#lib/strength.ts";
  import type { Block, Op, WorkoutSet } from "#lib/workout-store.svelte.ts";

  let { data } = $props();
  // svelte-ignore state_referenced_locally
  let name = $state(data.doc.workout.name);
  // svelte-ignore state_referenced_locally
  let notes = $state(data.doc.workout.notes ?? "");
  // svelte-ignore state_referenced_locally
  let blocks = $state<Block[]>(structuredClone(data.doc.workout.blocks));
  let saving = $state(false);
  let error = $state("");

  function addSet(block: Block) {
    const last = block.sets.at(-1);
    if (!last) return;
    block.sets.push({
      ...last,
      id: uuid(),
      position: positionAfter(block.sets.map(({ position }) => position)),
    });
  }

  async function save() {
    if (saving || !name.trim()) return;
    saving = true;
    error = "";
    const workout = data.doc.workout;
    const at = new Date().toISOString();
    const ops: Op[] = [];
    function upsert(blockId: string, set: WorkoutSet) {
      ops.push({
        ...set,
        type: Type8.SetUpsert,
        blockId,
        opId: uuid(),
        at,
        completedAt: set.completedAt ?? workout.endedAt,
      });
    }
    for (const [index, block] of blocks.entries()) {
      const original = workout.blocks[index];
      const sets = new Map(block.sets.map((set) => [set.id, set]));
      for (const old of original.sets) {
        const next = sets.get(old.id);
        if (!next)
          ops.push({ type: Type9.SetDelete, id: old.id, opId: uuid(), at });
        else if (JSON.stringify(next) !== JSON.stringify(old))
          upsert(block.id, next);
        sets.delete(old.id);
      }
      for (const set of sets.values()) upsert(block.id, set);
    }
    try {
      await runRequest(
        strengthControllerEditFinished(
          {
            id: workout.id,
            workoutEditDto: {
              revision: workout.revision,
              name: name.trim(),
              notes: notes.trim() || null,
              ops,
            },
          },
          getSdkRequestOptions(),
        ),
      );
      await goto(`/activities/${workout.activityId}`);
    } catch (cause) {
      error =
        (cause as { status?: number }).status === 409
          ? t("strength_edit_conflict")
          : t("strength_finish_failed");
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>{t("strength_edit_workout")} · Kondis</title></svelte:head>
<main class="mx-auto w-full max-w-2xl px-4 py-8">
  <a
    class="text-sm text-kumo-link"
    href={`/activities/${data.doc.workout.activityId}`}>‹ {t("back")}</a
  >
  <PageHeader title={t("strength_edit_workout")} />
  <form
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <label class="grid gap-1"
      >{t("name")}<input
        class="field"
        bind:value={name}
        maxlength="100"
        required
      /></label
    >
    <label class="grid gap-1"
      >{t("strength_notes")}<textarea
        class="field"
        rows="2"
        maxlength="4000"
        bind:value={notes}></textarea></label
    >
    {#each blocks as block (block.id)}
      <section class="grid gap-3 rounded-lg border border-kumo-hairline p-3">
        <h2 class="font-semibold">
          {data.doc.context.exercises.find(({ id }) => id === block.exerciseId)
            ?.name}
        </h2>
        {#each block.sets as set (set.id)}
          <div
            class="flex flex-wrap items-end gap-2 border-b border-kumo-hairline pb-2"
          >
            <label class="grid w-24 gap-1 text-sm"
              >{t("strength_weight")} (kg)<input
                class="field"
                type="number"
                min="0"
                max="2000"
                step="any"
                bind:value={set.weightKg}
              /></label
            >
            <label class="grid w-20 gap-1 text-sm"
              >{t("strength_reps")}<input
                class="field"
                type="number"
                min="0"
                max="1000"
                bind:value={set.reps}
              /></label
            >
            <label class="flex min-h-10 items-center gap-1 text-sm"
              ><input type="checkbox" bind:checked={set.failed} />{t(
                "strength_failed",
              )}</label
            >
            <button
              type="button"
              class="min-h-10 text-sm text-kumo-danger"
              onclick={() =>
                (block.sets = block.sets.filter(({ id }) => id !== set.id))}
              >{t("strength_delete_set")}</button
            >
          </div>
        {/each}
        <button
          type="button"
          class="justify-self-start text-sm font-medium text-kumo-link disabled:text-kumo-subtle"
          disabled={!block.sets.length}
          onclick={() => addSet(block)}>+ {t("strength_add_set")}</button
        >
      </section>
    {/each}
    {#if error}<p class="text-kumo-danger" role="alert">{error}</p>{/if}
    <button
      type="submit"
      class="justify-self-start rounded-lg bg-signal px-4 py-2 font-semibold text-kumo-inverse disabled:opacity-50"
      disabled={saving ||
        !name.trim() ||
        !blocks.some(({ sets }) => sets.length)}>{t("common_save")}</button
    >
  </form>
</main>

<style>
  .field {
    width: 100%;
    min-height: 2.5rem;
    border: 1px solid var(--color-kumo-line);
    border-radius: 0.5rem;
    padding: 0.5rem;
    background: var(--color-kumo-base);
  }
</style>
