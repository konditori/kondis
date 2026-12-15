<script lang="ts">
  import { Delete, Dumbbell, X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { t } from "#lib/i18n.ts";
  import { formatKg, loadPlates, type PlateKit } from "#lib/strength.ts";
  import BarbellDrawing from "./BarbellDrawing.svelte";

  let {
    field,
    initial,
    unit: initialUnit = "kg",
    kits,
    ondone,
    onplates,
    onclose,
  }: {
    field: "weight" | "reps";
    initial: number | null;
    unit?: "kg" | "lb";
    /** What a weight is loaded with in each unit: the active kilo gym and the active pound gym. */
    kits?: Record<"kg" | "lb", PlateKit>;
    ondone: (value: number | null, unit: "kg" | "lb") => void;
    onplates?: (weightKg: number, unit: "kg" | "lb") => void;
    onclose: () => void;
  } = $props();
  let open = $state(true);
  let input = $state("");
  let unit = $state<"kg" | "lb">("kg");
  let replace = $state(true);
  let weight = $derived(input === "" ? null : Number(input));
  const isWeight = $derived(field === "weight");
  const label = $derived(t(isWeight ? "strength_weight" : "strength_reps"));
  const kg = $derived(
    weight === null ? null : unit === "lb" ? weight * 0.45359237 : weight,
  );
  const loaded = $derived.by(() => {
    if (!kits) return undefined;
    const { weight: barWeight, plates, collars } = kits[unit];
    return loadPlates(weight ?? barWeight, barWeight, plates, collars);
  });

  $effect(() => {
    unit = initialUnit;
    input =
      initial === null
        ? ""
        : formatKg(
            isWeight && initialUnit === "lb" ? initial / 0.45359237 : initial,
          );
  });

  function close() {
    open = false;
    onclose();
  }

  function digit(key: string) {
    const next = replace ? (key === "." ? "0." : key) : input + key;
    const valid = isWeight ? /^\d{0,4}(?:\.\d{0,3})?$/ : /^\d{0,3}$/;
    if (!valid.test(next)) return;
    input = next;
    replace = false;
  }

  function erase() {
    input = replace ? "" : input.slice(0, -1);
    replace = false;
  }

  function changeUnit() {
    const previousKg = kg;
    unit = unit === "kg" ? "lb" : "kg";
    if (previousKg !== null)
      input = formatKg(unit === "lb" ? previousKg / 0.45359237 : previousKg);
    replace = true;
  }

  function save() {
    ondone(isWeight ? kg : weight, unit);
    close();
  }
</script>

<Dialog
  bind:open
  title={label}
  disablePointerDismissal
  onOpenChange={(next: boolean) => {
    if (!next) onclose();
  }}
  class="keypad"
>
  <Button
    variant="ghost"
    shape="circle"
    class="absolute top-2 right-3"
    aria-label={t("close")}
    onclick={close}><X size={20} /></Button
  >
  <div class="flex items-center gap-3 pb-3">
    {#if loaded && onplates}
      <button
        type="button"
        class="grid place-items-center rounded-lg border border-kumo-hairline px-2 py-1"
        aria-label={t("strength_plates_title")}
        onclick={() => {
          onplates(kg ?? 0, unit);
          close();
        }}
      >
        {#if kg}<BarbellDrawing
            load={loaded}
            barKg={kits
              ? kits[unit].weight * (unit === "lb" ? 0.45359237 : 1)
              : undefined}
            {unit}
            colours={kits?.[unit].colours}
            clip={kits ? kits[unit].collars > 0 : undefined}
            height={36}
            compact
          />{:else}<Dumbbell size={24} />{/if}
      </button>
    {/if}
    <output
      class={[
        "ml-auto rounded px-2 text-4xl font-semibold tabular-nums",
        replace && "bg-signal-soft text-signal-text",
      ]}>{input || "–"}</output
    >
    {#if isWeight}<button type="button" class="key" onclick={changeUnit}
        >{unit} ⇄</button
      >{/if}
  </div>
  <div class="grid grid-cols-3 gap-1.5">
    {#each ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as key (key)}
      <button type="button" class="key" onclick={() => digit(key)}>{key}</button
      >
    {/each}
    <button
      type="button"
      class="key"
      disabled={!isWeight}
      onclick={() => {
        digit(".");
      }}>.</button
    >
    <button
      type="button"
      class="key"
      onclick={() => {
        digit("0");
      }}>0</button
    >
    <button
      type="button"
      class="key"
      aria-label={t("strength_backspace")}
      onclick={erase}><Delete size={20} /></button
    >
  </div>
  <Button
    variant="primary"
    size="lg"
    class="mt-2 w-full justify-center"
    onclick={save}>{t("done")}</Button
  >
</Dialog>

<style>
  /* A sheet along the bottom edge, where the thumb is, as on a phone's own keypad. */
  :global(.keypad) {
    top: auto;
    bottom: 0;
    width: min(100%, 30rem);
    max-width: 100%;
    border-radius: 1.25rem 1.25rem 0 0;
    padding: 0.75rem 1rem calc(1rem + env(safe-area-inset-bottom));
  }
  /* The heading is a quiet label over the figure, not a page title. */
  :global(.keypad [data-dialog-title]) {
    font-size: 1rem;
    line-height: 2.25rem;
  }
  :global(.keypad > div) {
    margin-top: 0.25rem;
  }
  .key {
    display: grid;
    min-width: 2.75rem;
    min-height: 2.75rem;
    place-items: center;
    border-radius: 0.6rem;
    font-variant-numeric: tabular-nums;
    font-size: 1.125rem;
  }
  .key:not(.bg-signal) {
    background: var(--color-kumo-tint);
  }
  .key:disabled {
    visibility: hidden;
  }
</style>
