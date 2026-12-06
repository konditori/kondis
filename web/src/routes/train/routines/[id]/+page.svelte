<script lang="ts">
  import {
    StrengthSetKind,
    strengthControllerCreateRoutine,
    strengthControllerDeleteRoutine,
    strengthControllerUpdateRoutine,
    type RoutineInputDto,
  } from "@kondis/sdk/effect";
  import { ArrowDown, ArrowUp, Plus, Trash2 } from "@lucide/svelte";
  import { goto } from "$app/navigation";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  // svelte-ignore state_referenced_locally
  let name = $state(data.routine?.name ?? "");
  // svelte-ignore state_referenced_locally
  let notes = $state(data.routine?.notes ?? "");
  // svelte-ignore state_referenced_locally
  let blocks = $state<RoutineInputDto["plan"]["blocks"]>(
    structuredClone(data.routine?.plan.blocks ?? []),
  );
  let selected = $state("");
  let busy = $state(false);
  let failed = $state(false);

  function addBlock() {
    if (!selected || blocks.length >= 50) return;
    blocks.push({
      exerciseId: selected,
      sets: [{ kind: StrengthSetKind.Working }],
    });
    selected = "";
  }

  function move(index: number, offset: number) {
    const next = index + offset;
    if (next < 0 || next >= blocks.length) return;
    const reordered = blocks.slice();
    [reordered[index], reordered[next]] = [reordered[next], reordered[index]];
    blocks = reordered;
  }

  async function save() {
    if (!name.trim() || !blocks.length || busy) return;
    busy = true;
    failed = false;
    const routineInputDto: RoutineInputDto = {
      name: name.trim(),
      notes: notes.trim() || null,
      position: data.routine?.position,
      plan: { blocks: $state.snapshot(blocks) },
    };
    try {
      const options = getSdkRequestOptions();
      await runRequest(
        data.routine
          ? strengthControllerUpdateRoutine(
              { id: data.routine.id, routineInputDto },
              options,
            )
          : strengthControllerCreateRoutine({ routineInputDto }, options),
      );
      await goto("/train");
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!data.routine || busy || !confirm(t("strength_delete_routine_confirm")))
      return;
    busy = true;
    failed = false;
    try {
      await runRequest(
        strengthControllerDeleteRoutine(
          { id: data.routine.id },
          getSdkRequestOptions(),
        ),
      );
      await goto("/train");
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title>{data.routine?.name ?? t("strength_new_routine")} · Kondis</title
  ></svelte:head
>
<main class="mx-auto w-full max-w-2xl px-4 py-8">
  <a class="text-sm text-kumo-link" href="/train">‹ {t("strength_train")}</a>
  <PageHeader title={data.routine?.name ?? t("strength_new_routine")} />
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
        maxlength="2000"
        bind:value={notes}></textarea></label
    >
    {#each blocks as block, index}
      <section class="grid gap-3 rounded-lg border border-kumo-hairline p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="font-semibold">
            {data.exercises.find(({ id }) => id === block.exerciseId)?.name ??
              t("strength_exercises")}
          </h2>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="icon"
              aria-label={t("strength_move_up")}
              disabled={index === 0}
              onclick={() => {
                move(index, -1);
              }}><ArrowUp size={18} /></button
            >
            <button
              type="button"
              class="icon"
              aria-label={t("strength_move_down")}
              disabled={index === blocks.length - 1}
              onclick={() => {
                move(index, 1);
              }}><ArrowDown size={18} /></button
            >
            <button
              type="button"
              class="icon"
              aria-label={t("strength_remove_exercise")}
              onclick={() => blocks.splice(index, 1)}
              ><Trash2 size={18} /></button
            >
          </div>
        </div>
        {#each block.sets as set, setIndex}
          <div
            class="grid grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))_auto] items-end gap-1.5"
          >
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_sets")}<select class="field" bind:value={set.kind}>
                <option value={StrengthSetKind.Working}
                  >{t("strength_kind_working")}</option
                >
                <option value={StrengthSetKind.Warmup}
                  >{t("strength_kind_warmup")}</option
                >
                <option value={StrengthSetKind.Drop}
                  >{t("strength_kind_drop")}</option
                >
              </select></label
            >
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_weight")} (kg)<input
                class="field"
                type="number"
                min="0"
                max="2000"
                step="any"
                bind:value={set.targetWeightKg}
              /></label
            >
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_reps")}<input
                class="field"
                type="number"
                min="0"
                max="1000"
                bind:value={set.targetReps}
              /></label
            >
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_rpe")}<input
                class="field"
                type="number"
                min="1"
                max="10"
                step="any"
                bind:value={set.targetRpe}
              /></label
            >
            <button
              type="button"
              class="icon"
              aria-label={t("strength_delete_set")}
              onclick={() => block.sets.splice(setIndex, 1)}
              ><Trash2 size={18} /></button
            >
          </div>
        {/each}
        <div class="flex flex-wrap justify-between gap-2">
          <button
            type="button"
            class="inline-flex items-center gap-1 text-sm font-medium text-kumo-link"
            disabled={block.sets.length >= 50}
            onclick={() => block.sets.push({ kind: StrengthSetKind.Working })}
            ><Plus size={16} />{t("strength_add_set")}</button
          >
          <label class="flex items-center gap-2 text-sm text-kumo-subtle"
            >{t("strength_rest_edit")} (s)<input
              class="field w-20"
              type="number"
              min="0"
              max="3600"
              bind:value={block.restSeconds}
            /></label
          >
        </div>
      </section>
    {/each}
    <div class="flex gap-2">
      <select
        class="field min-w-0 flex-1"
        bind:value={selected}
        aria-label={t("strength_add_exercise")}
      >
        <option value="">{t("strength_add_exercise")}</option>
        {#each data.exercises.filter(({ archived }) => !archived) as exercise (exercise.id)}<option
            value={exercise.id}>{exercise.name}</option
          >{/each}
      </select>
      <button
        type="button"
        class="icon"
        aria-label={t("strength_add_exercise")}
        disabled={!selected || blocks.length >= 50}
        onclick={addBlock}><Plus size={20} /></button
      >
    </div>
    {#if failed}<p class="text-kumo-danger" role="alert">
        {t("strength_routine_failed")}
      </p>{/if}
    <div class="flex items-center justify-between gap-3">
      <button
        type="submit"
        class="rounded-lg bg-signal px-4 py-2 font-semibold text-kumo-inverse disabled:opacity-50"
        disabled={busy || !name.trim() || !blocks.length}
        >{t("strength_save_routine")}</button
      >
      {#if data.routine}<button
          type="button"
          class="text-sm font-medium text-kumo-danger"
          onclick={remove}
          disabled={busy}>{t("strength_delete_routine")}</button
        >{/if}
    </div>
  </form>
</main>

<style>
  .field {
    min-height: 2.5rem;
    border: 1px solid var(--color-kumo-line);
    border-radius: 0.5rem;
    padding: 0.5rem;
    background: var(--color-kumo-base);
  }
  .icon {
    display: grid;
    min-width: 2.5rem;
    height: 2.5rem;
    place-items: center;
    border-radius: 0.5rem;
    border: 1px solid var(--color-kumo-hairline);
  }
  .icon:disabled {
    opacity: 0.4;
  }
</style>
