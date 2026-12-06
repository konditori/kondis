<script lang="ts">
  import { EllipsisVertical, Plus, Weight } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
  import { formatKg } from "#lib/strength.ts";
  import type {
    Block,
    WorkoutSet,
    WorkoutStore,
  } from "#lib/workout-store.svelte.ts";
  import SetDisc from "./SetDisc.svelte";

  let {
    store,
    block,
    onplates,
  }: {
    store: WorkoutStore;
    block: Block;
    onplates: (set: WorkoutSet) => void;
  } = $props();

  const exercise = $derived(store.exercise(block.exerciseId));
  const previous = $derived(store.previous(block.exerciseId));
  const previousLine = $derived.by(() => {
    const working = previous?.sets.filter((s) => s.kind !== "warmup") ?? [];
    if (working.length === 0) return null;
    const weights = new Set(working.map((s) => s.weightKg));
    return weights.size === 1
      ? `${formatKg(working[0].weightKg)} × ${working.map((s) => s.reps ?? "–").join(", ")}`
      : working
          .map((s) => `${formatKg(s.weightKg)}×${s.reps ?? "–"}`)
          .join(", ");
  });
  const usesBar = $derived(exercise?.equipment === "barbell");

  let menuOpen = $state<string | null>(null);

  function label(set: WorkoutSet) {
    if (set.kind === "warmup") return "W";
    if (set.kind === "drop") return "D";
    return String(
      block.sets
        .filter((s) => s.kind !== "warmup")
        .findIndex((s) => s.id === set.id) + 1,
    );
  }

  function parse(value: string): number | null {
    const n = Number(value.replace(",", "."));
    return value.trim() === "" || Number.isNaN(n) ? null : n;
  }

  function recordLine(set: WorkoutSet) {
    const records = store.recordsFor(set.id);
    const e1rm = records.find((r) => r.kind === "e1rm");
    const top = e1rm ?? records[0];
    if (!top) return null;
    const key =
      top.kind === "e1rm"
        ? "strength_record_e1rm"
        : top.kind === "heaviest"
          ? "strength_record_heaviest"
          : "strength_record_reps";
    return t(key, { value: formatKg(top.value) });
  }

  function onkey(event: KeyboardEvent, set: WorkoutSet) {
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      store.addSet(block.id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      (event.currentTarget as HTMLInputElement).blur();
      if (set.completedAt === null) store.toggleSet(set, block);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const input = event.currentTarget as HTMLInputElement;
      const isWeight = input.dataset.field === "weight";
      const step = isWeight ? (exercise?.preference?.incrementKg ?? 2.5) : 1;
      const current = (isWeight ? set.weightKg : set.reps) ?? 0;
      const next = Math.max(
        0,
        current + (event.key === "ArrowUp" ? step : -step),
      );
      event.preventDefault();
      store.updateSet(
        set,
        block.id,
        isWeight ? { weightKg: next } : { reps: next },
      );
    }
  }
</script>

<section class="card" aria-labelledby="block-{block.id}">
  <header>
    <div class="title">
      <h2 id="block-{block.id}">{exercise?.name ?? ""}</h2>
      {#if previousLine}<p class="previous">
          {t("strength_previous", { sets: previousLine })}
        </p>{/if}
    </div>
    <button
      type="button"
      class="icon"
      aria-label={t("strength_remove_exercise")}
      title={t("strength_remove_exercise")}
      onclick={() => {
        if (confirm(t("strength_remove_exercise_confirm")))
          store.removeBlock(block.id);
      }}><EllipsisVertical size={20} /></button
    >
  </header>

  <button
    type="button"
    class="add-line"
    onclick={() => store.addSet(block.id, { kind: "warmup", reps: 10 })}
  >
    <Plus size={16} />{t("strength_add_warmup")}
  </button>

  <ol class="sets">
    {#each block.sets as set (set.id)}
      {@const record = store.recordsFor(set.id).length > 0}
      {@const line = recordLine(set)}
      <li class="row" class:warmup={set.kind === "warmup"}>
        <SetDisc
          label={label(set)}
          done={set.completedAt !== null}
          {record}
          onclick={() => store.toggleSet(set, block)}
        />
        <label class="field weight">
          <span class="sr-only">{t("strength_weight")}</span>
          <input
            data-field="weight"
            inputmode="decimal"
            value={set.weightKg ?? ""}
            placeholder={set.targetWeightKg != null
              ? formatKg(set.targetWeightKg)
              : "–"}
            onchange={(event) =>
              store.updateSet(set, block.id, {
                weightKg: parse(event.currentTarget.value),
              })}
            onkeydown={(event) => onkey(event, set)}
          /><span class="unit">kg</span>
        </label>
        {#if usesBar && set.weightKg}
          <button
            type="button"
            class="icon plates"
            aria-label={t("strength_plates_title")}
            onclick={() => onplates(set)}><Weight size={18} /></button
          >
        {/if}
        <label class="field reps">
          <span class="sr-only">{t("strength_reps")}</span>
          <input
            data-field="reps"
            inputmode="numeric"
            value={set.reps ?? ""}
            placeholder={set.targetReps != null ? String(set.targetReps) : "–"}
            onchange={(event) =>
              store.updateSet(set, block.id, {
                reps: parse(event.currentTarget.value),
              })}
            onkeydown={(event) => onkey(event, set)}
          /><span class="unit">{t("strength_reps_unit")}</span>
        </label>
        <div class="menu-anchor">
          <button
            type="button"
            class="icon"
            aria-label={t("strength_set_menu")}
            aria-expanded={menuOpen === set.id}
            onclick={() => (menuOpen = menuOpen === set.id ? null : set.id)}
            ><EllipsisVertical size={18} /></button
          >
          {#if menuOpen === set.id}
            <ul class="menu" role="menu">
              {#each [["warmup", "strength_kind_warmup"], ["working", "strength_kind_working"], ["drop", "strength_kind_drop"]] as const as [kind, key] (kind)}
                <li>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={set.kind === kind}
                    onclick={() => {
                      store.updateSet(set, block.id, {
                        kind: kind as WorkoutSet["kind"],
                      });
                      menuOpen = null;
                    }}>{t(key)}</button
                  >
                </li>
              {/each}
              <li>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={set.failed}
                  onclick={() => {
                    store.updateSet(set, block.id, { failed: !set.failed });
                    menuOpen = null;
                  }}>{t("strength_failed")}</button
                >
              </li>
              <li>
                <button
                  type="button"
                  role="menuitem"
                  class="danger"
                  onclick={() => {
                    store.removeSet(set.id);
                    menuOpen = null;
                  }}>{t("strength_delete_set")}</button
                >
              </li>
            </ul>
          {/if}
        </div>
        {#if line}<p class="record-line">{line}</p>{/if}
      </li>
    {/each}
  </ol>

  <button type="button" class="add-line" onclick={() => store.addSet(block.id)}>
    <Plus size={16} />{t("strength_add_set")}
  </button>
</section>

<style>
  .card {
    padding: 1rem 0.75rem 0.5rem 1rem;
    border: 1px solid var(--color-kumo-line, var(--border));
    border-radius: 1.25rem;
    background: var(--color-kumo-base);
  }
  header {
    display: flex;
    align-items: start;
    gap: 0.5rem;
  }
  .title {
    flex: 1;
    min-width: 0;
  }
  h2 {
    font-size: 1.1875rem;
    font-weight: 700;
    line-height: 1.3;
  }
  .previous {
    color: var(--color-kumo-subtle);
    font-size: 0.875rem;
    font-variant-numeric: tabular-nums;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    flex-shrink: 0;
    border-radius: 999px;
    color: var(--color-kumo-subtle);
  }
  .icon:hover {
    background: var(--color-kumo-tint);
  }
  .add-line {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    height: 2.75rem;
    padding: 0 0.25rem;
    color: var(--accent-text, var(--accent));
    font-weight: 600;
  }
  .sets {
    display: grid;
  }
  .row {
    display: grid;
    grid-template-columns: 3rem minmax(0, 1fr) auto minmax(0, 0.8fr) 2.5rem;
    grid-template-areas: "disc weight plates reps menu" ". line line line .";
    align-items: center;
    column-gap: 0.5rem;
    min-height: 3.75rem;
    padding: 0.25rem 0;
  }
  .row :global(.disc) {
    grid-area: disc;
  }
  .weight {
    grid-area: weight;
  }
  .plates {
    grid-area: plates;
  }
  .reps {
    grid-area: reps;
  }
  .menu-anchor {
    grid-area: menu;
    position: relative;
  }
  .field {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: 0.25rem;
    border-radius: 0.625rem;
  }
  .field:focus-within {
    background: var(--color-kumo-tint);
  }
  .field input {
    width: 100%;
    max-width: 5.5rem;
    background: none;
    text-align: right;
    font-size: 1.625rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
    outline: none;
  }
  .reps input {
    max-width: 3rem;
  }
  .field input::placeholder {
    color: var(--color-kumo-subtle);
    opacity: 0.55;
  }
  .warmup .field input {
    font-size: 1.25rem;
    color: var(--color-kumo-subtle);
  }
  .unit {
    color: var(--color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .record-line {
    grid-area: line;
    color: var(--color-medal-gold);
    font-size: 0.875rem;
    font-weight: 500;
  }
  .menu {
    position: absolute;
    right: 0;
    top: 2.75rem;
    z-index: 20;
    min-width: 11rem;
    padding: 0.375rem;
    border: 1px solid var(--border-strong);
    border-radius: 0.875rem;
    background: var(--raised, var(--surface));
    box-shadow: 0 16px 40px -16px rgb(0 0 0 / 0.5);
  }
  .menu button {
    width: 100%;
    padding: 0.625rem 0.75rem;
    border-radius: 0.5rem;
    text-align: left;
  }
  .menu button:hover {
    background: var(--color-kumo-tint);
  }
  .menu button[aria-checked="true"] {
    font-weight: 700;
  }
  .danger {
    color: var(--color-kumo-danger, #d33);
  }
</style>
