<script lang="ts">
  import { Dumbbell, EllipsisVertical, Plus } from "@lucide/svelte";
  import { EnteredUnit } from "@kondis/sdk/effect";
  import { t } from "#lib/i18n.ts";
  import { formatKg } from "#lib/strength.ts";
  import type {
    Block,
    WorkoutSet,
    WorkoutStore,
  } from "#lib/workout-store.svelte.ts";
  import SetDisc from "./SetDisc.svelte";
  import SetKeypad from "./SetKeypad.svelte";

  let {
    store,
    block,
    onplates,
    onreplace,
  }: {
    store: WorkoutStore;
    block: Block;
    onplates: (set: WorkoutSet) => void;
    onreplace: () => void;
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
  const isTimed = $derived(exercise?.measure.endsWith("duration") ?? false);
  const hasWeight = $derived(
    !["duration", "distance_duration", "reps"].includes(
      exercise?.measure ?? "",
    ),
  );
  const nextBlock = $derived(
    store.workout.blocks[
      store.workout.blocks.findIndex(({ id }) => id === block.id) + 1
    ],
  );

  let menuOpen = $state<string | null>(null);
  let keypad = $state<{ setId: string; field: "weight" | "reps" } | null>(null);
  let touch = $state(false);
  const editing = $derived(
    keypad && block.sets.find(({ id }) => id === keypad?.setId),
  );

  $effect(() => {
    const query = matchMedia("(pointer: coarse)");
    const update = () => (touch = query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  });

  function displayWeight(kg: number | null, unit: EnteredUnit) {
    return kg === null
      ? ""
      : formatKg(unit === EnteredUnit.Lb ? kg / 0.45359237 : kg);
  }

  function label(set: WorkoutSet) {
    if (set.kind === "warmup") return t("strength_warmup_abbr");
    if (set.kind === "drop") return t("strength_drop_abbr");
    return String(
      block.sets
        .filter((s) => s.kind !== "warmup")
        .findIndex((s) => s.id === set.id) + 1,
    );
  }

  function parse(value: string): number | null {
    const n = Number(value.replace(",", "."));
    return value.trim() === "" || !Number.isFinite(n) || n < 0 ? null : n;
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

<svelte:window
  onkeydown={(event) => {
    if (event.key === "Escape") menuOpen = null;
  }}
/>
{#if menuOpen}<button
    type="button"
    class="spotlight"
    aria-label={t("close")}
    onclick={() => (menuOpen = null)}
  ></button>{/if}
<section class="card" aria-labelledby="block-{block.id}">
  <header class:focused={menuOpen === block.id}>
    <div class="title">
      <h2 id="block-{block.id}">{exercise?.name ?? ""}</h2>
      {#if previousLine}<p class="previous">
          {t("strength_previous", { sets: previousLine })}
        </p>{/if}
      {#if block.note}<p class="previous">{block.note}</p>{/if}
      {#if block.supersetKey}<span class="text-xs font-medium text-signal-text"
          >{t("strength_superset")}</span
        >{/if}
    </div>
    <div class="menu-anchor">
      <button
        type="button"
        class="icon"
        aria-label={t("strength_exercise_options")}
        aria-expanded={menuOpen === block.id}
        onclick={() => (menuOpen = menuOpen === block.id ? null : block.id)}
        ><EllipsisVertical size={20} /></button
      >
      {#if menuOpen === block.id}
        <ul class="menu">
          {#if exercise}<li>
              <a href={`/train/exercises/${exercise.id}`}
                >{t("strength_exercise_history")}</a
              >
            </li>{/if}
          <li>
            <button
              type="button"
              onclick={() => {
                const value = prompt(
                  t("strength_rest_edit"),
                  String(store.restSecondsFor(block)),
                );
                if (value !== null) {
                  const seconds = Number(value);
                  if (
                    Number.isInteger(seconds) &&
                    seconds >= 0 &&
                    seconds <= 3600
                  )
                    store.updateBlock(block, {
                      restSeconds: value.trim() ? seconds : null,
                    });
                }
                menuOpen = null;
              }}>{t("strength_rest_edit")}</button
            >
          </li>
          {#if nextBlock}<li>
              <button
                type="button"
                onclick={() => {
                  store.toggleSuperset(block);
                  menuOpen = null;
                }}
                >{t(
                  block.supersetKey &&
                    nextBlock.supersetKey === block.supersetKey
                    ? "strength_remove_superset"
                    : "strength_superset_next",
                )}</button
              >
            </li>{/if}
          <li>
            <button
              type="button"
              onclick={() => {
                onreplace();
                menuOpen = null;
              }}>{t("strength_replace_exercise")}</button
            >
          </li>
          <li>
            <button
              type="button"
              onclick={() => {
                const note = prompt(t("strength_notes"), block.note ?? "");
                if (note !== null)
                  store.updateBlock(block, {
                    note: note.trim().slice(0, 1000) || null,
                  });
                menuOpen = null;
              }}>{t("strength_notes")}</button
            >
          </li>
          <li>
            <button
              type="button"
              class="danger"
              onclick={() => {
                if (confirm(t("strength_remove_exercise_confirm")))
                  store.removeBlock(block.id);
                menuOpen = null;
              }}>{t("strength_remove_exercise")}</button
            >
          </li>
        </ul>
      {/if}
    </div>
  </header>

  <button
    type="button"
    class="add-line"
    onclick={() => store.addWarmups(block)}
  >
    <Plus size={16} />{t("strength_add_warmup")}
  </button>

  <ol class="sets">
    {#each block.sets as set (set.id)}
      {@const record = store.recordsFor(set.id).length > 0}
      {@const line = recordLine(set)}
      <li
        class="row"
        class:warmup={set.kind === "warmup"}
        class:focused={menuOpen === set.id}
      >
        <SetDisc
          label={label(set)}
          done={set.completedAt !== null}
          {record}
          onclick={() => store.toggleSet(set, block)}
        />
        {#if hasWeight}<label class="field weight">
            <span class="sr-only">{t("strength_weight")}</span>
            <input
              data-field="weight"
              inputmode={touch ? "none" : "decimal"}
              readonly={touch}
              value={displayWeight(set.weightKg, set.enteredUnit)}
              placeholder={set.targetWeightKg != null
                ? displayWeight(set.targetWeightKg, set.enteredUnit)
                : "–"}
              onclick={() => {
                if (touch) keypad = { setId: set.id, field: "weight" };
              }}
              onchange={(event) => {
                const value = parse(event.currentTarget.value);
                store.updateSet(set, block.id, {
                  weightKg:
                    value === null
                      ? null
                      : Math.min(
                          2000,
                          set.enteredUnit === EnteredUnit.Lb
                            ? value * 0.45359237
                            : value,
                        ),
                });
              }}
              onkeydown={(event) => onkey(event, set)}
            /><span class="unit">{set.enteredUnit}</span>
          </label>{:else if exercise?.measure === "distance_duration"}
          <label class="field weight"
            ><span class="sr-only">{t("strength_distance")}</span><input
              inputmode="decimal"
              value={set.distanceM ?? ""}
              placeholder={"–"}
              onchange={(event) =>
                store.updateSet(set, block.id, {
                  distanceM: parse(event.currentTarget.value),
                })}
            /><span class="unit">{t("strength_unit_m")}</span></label
          >
        {/if}
        {#if usesBar && set.weightKg}
          <button
            type="button"
            class="icon plates"
            aria-label={t("strength_plates_title")}
            onclick={() => {
              onplates(set);
            }}><Dumbbell size={18} /></button
          >
        {/if}
        {#if isTimed}
          <label class="field reps"
            ><span class="sr-only">{t("strength_duration")}</span><input
              inputmode="numeric"
              value={set.durationSeconds ?? ""}
              placeholder={"–"}
              onchange={(event) => {
                const value = parse(event.currentTarget.value);
                store.updateSet(set, block.id, {
                  durationSeconds:
                    value === null ? null : Math.min(86400, Math.round(value)),
                });
              }}
            /><span class="unit">{t("strength_unit_s")}</span></label
          >
        {:else}<label class="field reps">
            <span class="sr-only">{t("strength_reps")}</span>
            <input
              data-field="reps"
              inputmode={touch ? "none" : "numeric"}
              readonly={touch}
              value={set.reps ?? ""}
              placeholder={set.targetReps != null
                ? String(set.targetReps)
                : "–"}
              onclick={() => {
                if (touch) keypad = { setId: set.id, field: "reps" };
              }}
              onchange={(event) => {
                const value = parse(event.currentTarget.value);
                store.updateSet(set, block.id, {
                  reps:
                    value === null ? null : Math.min(1000, Math.round(value)),
                });
              }}
              onkeydown={(event) => onkey(event, set)}
            /><span class="unit">{t("strength_reps_unit")}</span>
          </label>{/if}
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
                  role="menuitem"
                  onclick={() => {
                    const note = prompt(t("strength_notes"), set.note ?? "");
                    if (note !== null)
                      store.updateSet(set, block.id, {
                        note: note.trim().slice(0, 1000) || null,
                      });
                    menuOpen = null;
                  }}>{t("strength_notes")}</button
                >
              </li>
              <li>
                <button
                  type="button"
                  role="menuitem"
                  onclick={() => {
                    const useRir = exercise?.preference?.effort === "rir";
                    const value = prompt(
                      useRir ? "RIR" : "RPE",
                      String((useRir ? set.rir : set.rpe) ?? ""),
                    );
                    if (value !== null) {
                      const effort = parse(value);
                      if (
                        effort === null ||
                        (effort <= 10 &&
                          (useRir ? Number.isInteger(effort) : effort >= 1))
                      )
                        store.updateSet(
                          set,
                          block.id,
                          useRir ? { rir: effort } : { rpe: effort },
                        );
                    }
                    menuOpen = null;
                  }}
                  >{exercise?.preference?.effort === "rir"
                    ? "RIR"
                    : "RPE"}</button
                >
              </li>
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
        {#if line || set.note}<p class="record-line">
            {line}{#if line && set.note}<br />{/if}{#if set.note}<span
                class="text-kumo-subtle">{set.note}</span
              >{/if}
          </p>{/if}
      </li>
    {/each}
  </ol>

  <button type="button" class="add-line" onclick={() => store.addSet(block.id)}>
    <Plus size={16} />{t("strength_add_set")}
  </button>
</section>

{#if keypad && editing}
  {@const set = editing}
  {@const field = keypad.field}
  {@const preferences = store.doc.context.preferences}
  <SetKeypad
    {field}
    initial={field === "weight" ? set.weightKg : set.reps}
    unit={set.enteredUnit}
    bar={field === "weight" && usesBar
      ? {
          weight: exercise?.preference?.barKg ?? preferences.barKg,
          collars: preferences.collarKg,
          plates: preferences.plates,
        }
      : undefined}
    ondone={(value, unit) =>
      store.updateSet(
        set,
        block.id,
        field === "weight"
          ? {
              weightKg: value === null ? null : Math.min(2000, value),
              enteredUnit: unit === "lb" ? EnteredUnit.Lb : EnteredUnit.Kg,
            }
          : { reps: value },
      )}
    onplates={field === "weight" && usesBar
      ? (weightKg) => onplates({ ...set, weightKg })
      : undefined}
    onclose={() => (keypad = null)}
  />
{/if}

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
  .spotlight {
    position: fixed;
    inset: 0;
    z-index: 45;
    background: rgb(0 0 0 / 0.28);
    backdrop-filter: blur(3px);
  }
  .focused {
    position: relative;
    z-index: 46;
    background: var(--color-kumo-base);
    border-radius: 0.75rem;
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
    background: var(--color-kumo-base);
    box-shadow: 0 16px 40px -16px rgb(0 0 0 / 0.5);
  }
  .menu button,
  .menu a {
    display: block;
    width: 100%;
    padding: 0.625rem 0.75rem;
    border-radius: 0.5rem;
    text-align: left;
  }
  .menu button:hover,
  .menu a:hover {
    background: var(--color-kumo-tint);
  }
  .menu button[aria-checked="true"] {
    font-weight: 700;
  }
  .danger {
    color: var(--color-kumo-danger, #d33);
  }
</style>
