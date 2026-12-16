<script lang="ts">
  import {
    strengthControllerEditFinished,
    Type8,
    Type9,
  } from "@kondis/sdk/effect";
  import { goto } from "$app/navigation";
  import { Plus, Trash2 } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Input } from "kumo-svelte/components/input";
  import { InputArea } from "kumo-svelte/components/input-area";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { requestErrorMessage, t } from "#lib/i18n.ts";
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

  /** An emptied number field clears the value. */
  function numberOrNull(value: string): number | null {
    return value === "" ? null : Number(value);
  }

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
          : requestErrorMessage(cause, "strength_finish_failed");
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
    <Input label={t("name")} bind:value={name} maxlength={100} required />
    <InputArea
      label={t("strength_notes")}
      rows={2}
      maxlength={4000}
      bind:value={notes}
    />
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
              >{t("strength_weight")} (kg)<Input
                type="number"
                min="0"
                max="2000"
                step="any"
                value={set.weightKg ?? ""}
                onValueChange={(value) => (set.weightKg = numberOrNull(value))}
              /></label
            >
            <label class="grid w-20 gap-1 text-sm"
              >{t("strength_reps")}<Input
                type="number"
                min="0"
                max="1000"
                value={set.reps ?? ""}
                onValueChange={(value) => (set.reps = numberOrNull(value))}
              /></label
            >
            <div class="flex min-h-9 items-center">
              <Checkbox
                label={t("strength_failed")}
                checked={set.failed}
                onCheckedChange={(checked) => (set.failed = checked)}
              />
            </div>
            <Button
              shape="square"
              variant="ghost"
              class="text-kumo-danger"
              aria-label={t("strength_delete_set")}
              onclick={() =>
                (block.sets = block.sets.filter(({ id }) => id !== set.id))}
              ><Trash2 size={18} /></Button
            >
          </div>
        {/each}
        <Button
          variant="ghost"
          icon={Plus}
          disabled={!block.sets.length}
          onclick={() => addSet(block)}>{t("strength_add_set")}</Button
        >
      </section>
    {/each}
    {#if error}<p class="text-kumo-danger" role="alert">{error}</p>{/if}
    <Button
      type="submit"
      variant="primary"
      disabled={saving ||
        !name.trim() ||
        !blocks.some(({ sets }) => sets.length)}>{t("common_save")}</Button
    >
  </form>
</main>
