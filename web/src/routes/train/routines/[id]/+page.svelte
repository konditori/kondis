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
  import { Button } from "kumo-svelte/components/button";
  import { Input } from "kumo-svelte/components/input";
  import { InputArea } from "kumo-svelte/components/input-area";
  import { Select } from "kumo-svelte/components/select";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";
  import { previousPage } from "#lib/previous-page.svelte.ts";

  let { data } = $props();
  const back = previousPage();
  // svelte-ignore state_referenced_locally
  let name = $state(data.routine?.name ?? "");
  // svelte-ignore state_referenced_locally
  let notes = $state(data.routine?.notes ?? "");
  // svelte-ignore state_referenced_locally
  let blocks = $state<RoutineInputDto["plan"]["blocks"]>(
    structuredClone(data.routine?.plan.blocks ?? []),
  );
  let selected = $state("");
  const setKinds = $derived([
    { value: StrengthSetKind.Working, label: t("strength_kind_working") },
    { value: StrengthSetKind.Warmup, label: t("strength_kind_warmup") },
    { value: StrengthSetKind.Drop, label: t("strength_kind_drop") },
  ]);
  const exerciseOptions = $derived(
    data.exercises
      .filter(({ archived }) => !archived)
      .map(({ id, name }) => ({ value: id, label: name })),
  );

  /** An emptied number field clears the target. */
  function numberOrNull(value: string): number | null {
    return value === "" ? null : Number(value);
  }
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
      await goto(back.href);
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
      await goto(back.href);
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
  <a class="text-sm text-kumo-link" href={back.href}>‹ {t("back")}</a>
  <PageHeader title={data.routine?.name ?? t("strength_new_routine")} />
  <form
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <Input label={t("name")} bind:value={name} maxlength={100} required />
    <InputArea
      label={t("strength_notes")}
      rows={2}
      maxlength={2000}
      bind:value={notes}
    />
    {#each blocks as block, index}
      <section class="grid gap-3 rounded-lg border border-kumo-hairline p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="font-semibold">
            {data.exercises.find(({ id }) => id === block.exerciseId)?.name ??
              t("strength_exercises")}
          </h2>
          <div class="flex items-center gap-1">
            <Button
              shape="square"
              variant="ghost"
              aria-label={t("strength_move_up")}
              disabled={index === 0}
              onclick={() => {
                move(index, -1);
              }}><ArrowUp size={18} /></Button
            >
            <Button
              shape="square"
              variant="ghost"
              aria-label={t("strength_move_down")}
              disabled={index === blocks.length - 1}
              onclick={() => {
                move(index, 1);
              }}><ArrowDown size={18} /></Button
            >
            <Button
              shape="square"
              variant="ghost"
              aria-label={t("strength_remove_exercise")}
              onclick={() => blocks.splice(index, 1)}
              ><Trash2 size={18} /></Button
            >
          </div>
        </div>
        {#each block.sets as set, setIndex}
          {@const kindId = `set-kind-${index}-${setIndex}`}
          <div
            class="grid grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))_auto] items-end gap-1.5"
          >
            <div class="grid min-w-0 grid-cols-1 gap-1 text-xs">
              <label for={kindId}>{t("strength_sets")}</label>
              <Select
                id={kindId}
                aria-label={t("strength_sets")}
                items={setKinds}
                bind:value={set.kind}
              />
            </div>
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_weight")} (kg)<Input
                type="number"
                min="0"
                max="2000"
                step="any"
                value={set.targetWeightKg ?? ""}
                onValueChange={(value) =>
                  (set.targetWeightKg = numberOrNull(value))}
              /></label
            >
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_reps")}<Input
                type="number"
                min="0"
                max="1000"
                value={set.targetReps ?? ""}
                onValueChange={(value) =>
                  (set.targetReps = numberOrNull(value))}
              /></label
            >
            <label class="grid min-w-0 gap-1 text-xs"
              >{t("strength_rpe")}<Input
                type="number"
                min="1"
                max="10"
                step="any"
                value={set.targetRpe ?? ""}
                onValueChange={(value) => (set.targetRpe = numberOrNull(value))}
              /></label
            >
            <Button
              shape="square"
              variant="ghost"
              aria-label={t("strength_delete_set")}
              onclick={() => block.sets.splice(setIndex, 1)}
              ><Trash2 size={18} /></Button
            >
          </div>
        {/each}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            icon={Plus}
            disabled={block.sets.length >= 50}
            onclick={() => block.sets.push({ kind: StrengthSetKind.Working })}
            >{t("strength_add_set")}</Button
          >
          <label class="flex items-center gap-2 text-sm text-kumo-subtle"
            >{t("strength_rest_edit")} (s)<Input
              class="w-20"
              type="number"
              min="0"
              max="3600"
              value={block.restSeconds ?? ""}
              onValueChange={(value) =>
                (block.restSeconds = numberOrNull(value))}
            /></label
          >
        </div>
      </section>
    {/each}
    <div class="flex gap-2">
      <div class="min-w-0 flex-1">
        <Select
          aria-label={t("strength_add_exercise")}
          placeholder={t("strength_add_exercise")}
          items={exerciseOptions}
          bind:value={selected}
        />
      </div>
      <Button
        shape="square"
        aria-label={t("strength_add_exercise")}
        disabled={!selected || blocks.length >= 50}
        onclick={addBlock}><Plus size={20} /></Button
      >
    </div>
    {#if failed}<p class="text-kumo-danger" role="alert">
        {t("strength_routine_failed")}
      </p>{/if}
    <div class="flex items-center justify-between gap-3">
      <Button
        type="submit"
        variant="primary"
        disabled={busy || !name.trim() || !blocks.length}
        >{t("strength_save_routine")}</Button
      >
      {#if data.routine}<Button
          variant="secondary-destructive"
          icon={Trash2}
          onclick={remove}
          disabled={busy}>{t("strength_delete_routine")}</Button
        >{/if}
    </div>
  </form>
</main>
