<script lang="ts">
  import { X } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
  import BarbellDrawing from "./BarbellDrawing.svelte";
  import {
    formatKg,
    loadPlates,
    plateColour,
    type PlateStock,
  } from "#lib/strength.ts";

  let {
    weightKg,
    barKg,
    collarKg,
    plates,
    onapply,
    onclose,
  }: {
    weightKg: number;
    barKg: number;
    collarKg: number;
    plates: PlateStock[];
    onapply: (weightKg: number) => void;
    onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let target = $state(String(weightKg));
  const value = $derived(Number(target.replace(",", ".")) || 0);
  const load = $derived(loadPlates(value, barKg, plates, collarKg));
  let dialog: HTMLDialogElement;

  $effect(() => {
    dialog.showModal();
  });
</script>

<dialog
  bind:this={dialog}
  class="plates"
  aria-labelledby="plates-title"
  {onclose}
>
  <header>
    <h2 id="plates-title">{t("strength_plates_title")}</h2>
    <button
      type="button"
      class="icon"
      aria-label={t("close")}
      onclick={() => dialog.close()}><X size={22} /></button
    >
  </header>

  <div class="stage">
    <BarbellDrawing {load} height={200} />
  </div>

  <p class="total">
    <span class="figure">{formatKg(load.totalKg)}</span><span class="unit"
      >kg</span
    >
  </p>
  {#if load.shortKg > 0}
    <p class="short">
      {t("strength_plates_short", { kg: formatKg(load.shortKg) })}
    </p>
  {/if}

  <ul class="per-side" aria-label={t("strength_plates_per_side")}>
    <li class="bar-chip">
      <span>{t("strength_bar")}</span><strong>{formatKg(barKg)}</strong>
    </li>
    {#each load.perSide as plate (plate.weightKg)}
      {@const colour = plateColour(plate.weightKg)}
      <li>
        <span
          class="chip"
          style:background={colour.fill}
          style:border-color={colour.edge}
          style:color={plate.weightKg >= 5 && plate.weightKg < 10
            ? "#202226"
            : "#fff"}>{formatKg(plate.weightKg)}</span
        >
        <span class="times">× {plate.count}</span>
      </li>
    {/each}
  </ul>

  <form
    class="apply"
    onsubmit={(event) => {
      event.preventDefault();
      onapply(value);
      dialog.close();
    }}
  >
    <label>
      <span>{t("strength_weight")}</span>
      <input inputmode="decimal" bind:value={target} />
      <span class="unit">kg</span>
    </label>
    <button type="submit" class="primary">{t("strength_update_set")}</button>
  </form>
</dialog>

<style>
  .plates {
    width: min(36rem, 100vw);
    max-width: 100vw;
    max-height: 100dvh;
    margin: auto;
    padding: 1rem 1.25rem 1.5rem;
    border: 1px solid var(--color-kumo-line, var(--border));
    border-radius: 1.25rem;
    background: var(--page);
    color: var(--color-kumo-default);
  }
  .plates::backdrop {
    background: rgb(0 0 0 / 0.55);
    backdrop-filter: blur(4px);
  }
  @media (max-width: 640px) {
    .plates {
      width: 100vw;
      height: 100dvh;
      border-radius: 0;
      border: 0;
    }
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    font-size: 1.25rem;
    font-weight: 600;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 999px;
  }
  .stage {
    display: flex;
    justify-content: center;
    padding: 1.5rem 0 1rem;
    overflow-x: auto;
  }
  .total {
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .figure {
    font-size: 3.5rem;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .unit {
    margin-left: 0.25rem;
    font-size: 0.875rem;
    color: var(--color-kumo-subtle);
  }
  .short {
    text-align: center;
    color: var(--color-kumo-subtle);
  }
  .per-side {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.75rem 1rem;
    margin: 1.25rem 0 1.5rem;
  }
  .per-side li {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    font-variant-numeric: tabular-nums;
  }
  .chip {
    display: grid;
    place-items: center;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 999px;
    border: 2px solid;
    font-size: 0.875rem;
    font-weight: 700;
  }
  .bar-chip {
    flex-direction: column;
    gap: 0 !important;
    color: var(--color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .bar-chip strong {
    color: var(--color-kumo-default);
    font-size: 1rem;
  }
  .times {
    color: var(--color-kumo-subtle);
  }
  .apply {
    display: flex;
    gap: 0.75rem;
    align-items: end;
  }
  .apply label {
    display: flex;
    flex: 1;
    align-items: baseline;
    gap: 0.5rem;
    padding: 0.5rem 0.875rem;
    border-radius: 0.75rem;
    background: var(--color-kumo-tint);
  }
  .apply label > span:first-child {
    color: var(--color-kumo-subtle);
    font-size: 0.875rem;
  }
  .apply input {
    width: 100%;
    min-width: 0;
    background: none;
    font-size: 1.5rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    text-align: right;
    outline: none;
  }
  .primary {
    height: 3.25rem;
    padding: 0 1.25rem;
    border-radius: 999px;
    background: var(--accent-fill, var(--accent));
    color: var(--on-accent);
    font-weight: 600;
  }
</style>
