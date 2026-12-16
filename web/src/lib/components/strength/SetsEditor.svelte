<script lang="ts">
  import { StrengthSetKind } from "@kondis/sdk/effect";
  import { Plus, Trash2 } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Input } from "kumo-svelte/components/input";
  import { t } from "#lib/i18n.ts";
  import {
    asWeightUnit,
    formatKg,
    fromUnit,
    positionAfter,
    toUnit,
    uuid,
  } from "#lib/strength.ts";
  import type { Block, Exercise } from "#lib/workout-store.svelte.ts";
  import WarmupIcon from "./WarmupIcon.svelte";

  /* The finished workout's sets as rows to change in place. A row reads like the logged set it edits,
     weight then reps, and each set keeps the unit it was entered in. */
  let {
    blocks = $bindable(),
    exercises,
  }: { blocks: Block[]; exercises: readonly Exercise[] } = $props();

  type Set = Block["sets"][number];

  function exerciseName(id: string): string {
    return exercises.find((exercise) => exercise.id === id)?.name ?? "";
  }

  function workingNumber(block: Block, index: number): number {
    return block.sets
      .slice(0, index + 1)
      .filter(({ kind }) => kind === "working").length;
  }

  function weightValue(set: Set): string {
    return set.weightKg === null
      ? ""
      : formatKg(toUnit(set.weightKg, asWeightUnit(set.enteredUnit)));
  }

  function setWeight(set: Set, value: string) {
    set.weightKg =
      value === ""
        ? null
        : fromUnit(Number(value), asWeightUnit(set.enteredUnit));
  }

  function addSet(block: Block) {
    const last = block.sets.at(-1);
    if (!last) return;
    block.sets.push({
      ...last,
      id: uuid(),
      // A set added after the warm-ups is the first working set.
      kind: last.kind === "warmup" ? StrengthSetKind.Working : last.kind,
      position: positionAfter(block.sets.map(({ position }) => position)),
    });
  }
</script>

<div class="grid gap-5">
  {#each blocks as block (block.id)}
    {@const name = exerciseName(block.exerciseId)}
    <section class="grid gap-1" aria-label={name}>
      <h3 class="text-base font-semibold">{name}</h3>
      <ol class="divide-y divide-kumo-hairline">
        {#each block.sets as set, index (set.id)}
          {@const unit = asWeightUnit(set.enteredUnit)}
          <li
            class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 tabular-nums"
          >
            <span
              class="grid size-8 shrink-0 place-items-center rounded-full border border-kumo-hairline text-sm font-medium text-kumo-subtle"
            >
              {#if set.kind === "warmup"}
                <span title={t("strength_kind_warmup")}
                  ><WarmupIcon size={18} /><span class="sr-only"
                    >{t("strength_kind_warmup")}</span
                  ></span
                >
              {:else if set.kind === "drop"}
                <abbr title={t("strength_kind_drop")} class="no-underline"
                  >{t("strength_drop_abbr")}</abbr
                >
              {:else}
                {workingNumber(block, index)}
              {/if}
            </span>
            <span class="flex items-center gap-1.5">
              <Input
                class="w-20 text-right"
                type="number"
                inputmode="decimal"
                min="0"
                max={unit === "lb" ? "4400" : "2000"}
                step="any"
                aria-label={`${t("strength_weight")} (${unit})`}
                value={weightValue(set)}
                onValueChange={(value: string) => setWeight(set, value)}
              />
              <span class="text-sm text-kumo-subtle">{unit}</span>
            </span>
            <span class="flex items-center gap-1.5">
              <span class="text-sm text-kumo-subtle" aria-hidden="true">×</span>
              <Input
                class="w-16 text-right"
                type="number"
                inputmode="numeric"
                min="0"
                max="1000"
                aria-label={t("strength_reps")}
                value={set.reps ?? ""}
                onValueChange={(value: string) =>
                  (set.reps = value === "" ? null : Number(value))}
              />
            </span>
            <span class="ml-1">
              <Checkbox
                label={t("strength_failed")}
                checked={set.failed}
                onCheckedChange={(checked: boolean) => (set.failed = checked)}
              />
            </span>
            <Button
              shape="square"
              variant="ghost"
              class="ml-auto text-kumo-danger"
              aria-label={t("strength_delete_set")}
              onclick={() =>
                (block.sets = block.sets.filter(({ id }) => id !== set.id))}
              ><Trash2 size={18} /></Button
            >
          </li>
        {/each}
      </ol>
      <div>
        <Button
          variant="ghost"
          size="sm"
          icon={Plus}
          disabled={!block.sets.length}
          onclick={() => addSet(block)}>{t("strength_add_set")}</Button
        >
      </div>
    </section>
  {/each}
</div>
