<script lang="ts">
  import {
    ArrowLeft,
    CircleAlert,
    Info,
    Pencil,
    Warehouse,
    X,
  } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { Input } from "kumo-svelte/components/input";
  import { InputGroup } from "kumo-svelte/components/input-group";
  import { Radio } from "kumo-svelte/components/radio";
  import {
    gymName,
    gymsOf,
    replaceGym,
    saveGyms,
    unitName,
  } from "#lib/gyms.svelte.ts";
  import { t } from "#lib/i18n.ts";
  import {
    formatKg,
    fromUnit,
    gymKit,
    loadPlates,
    plateLook,
    toUnit,
    type Gym,
    type WeightUnit,
  } from "#lib/strength.ts";
  import type { WorkoutStore } from "#lib/workout-store.svelte.ts";
  import BarbellDrawing from "./BarbellDrawing.svelte";
  import GymManager from "./GymManager.svelte";

  /* StrengthLog's plate calculator: the plates for each side drawn on the bar, a summary to load from, and
     the gym it loads from, with its bars, collars and plates a tap away. */
  let {
    store,
    weightKg,
    unit: setUnit = "kg",
    exerciseBarKg = null,
    onapply,
    onclose,
  }: {
    store: WorkoutStore;
    weightKg: number;
    unit?: WeightUnit;
    /** The exercise's own bar, in kilos, over the gym's. */
    exerciseBarKg?: number | null;
    /** Saves the set at this weight, entered in [unit]. */
    onapply: (weightKg: number, unit: WeightUnit) => void;
    onclose: () => void;
  } = $props();

  let open = $state(true);
  let view = $state<"calc" | "setup" | "gyms">("calc");
  let editGym = $state<string | null>(null);
  let info = $state(false);
  let error = $state("");
  // svelte-ignore state_referenced_locally
  let unit = $state<WeightUnit>(setUnit);
  // svelte-ignore state_referenced_locally
  let target = $state(
    String(Math.round(toUnit(weightKg, setUnit) * 100) / 100),
  );
  /** A bar picked here, over the exercise's and the gym's. */
  let pickedBar = $state<number | null>(null);
  let counting = $state<number | null>(null);
  let countText = $state("");
  let countUnlimited = $state(true);
  const countValid = $derived(
    countUnlimited ||
      (countText.trim() !== "" &&
        Math.round(Number(countText)) >= 0 &&
        Math.round(Number(countText)) <= 99),
  );

  const gyms = $derived(gymsOf(store));
  const kit = $derived(
    gymKit(unit, store.doc.context.preferences, exerciseBarKg),
  );
  const gym = $derived(kit.gym);
  const bar = $derived(pickedBar ?? kit.weight);
  const value = $derived(Number(target.replace(",", ".")) || 0);
  const kg = $derived(fromUnit(value, unit));
  const load = $derived(loadPlates(value, bar, kit.plates, kit.collars));
  const unitLabel = $derived(
    t(unit === "lb" ? "strength_unit_lb" : "strength_unit_kg"),
  );
  const sameUnit = $derived(gyms.filter((one) => one.unit === unit));

  function close() {
    open = false;
    onclose();
  }

  async function changeGym(next: Gym) {
    if (!gym) return;
    error = (await saveGyms(store, replaceGym(gyms, next))) ?? "";
  }

  function switchUnit(next: WeightUnit) {
    if (next === unit) return;
    target = String(
      Math.round(toUnit(fromUnit(value, unit), next) * 100) / 100,
    );
    unit = next;
    pickedBar = null;
  }

  function openCount(weight: number) {
    const plate = gym?.plates.find((one) => one.weight === weight);
    if (!plate) return;
    counting = weight;
    countUnlimited = plate.count === null;
    countText = plate.count === null ? "" : String(plate.count);
  }

  function saveCount() {
    if (!gym || counting === null || !countValid) return;
    const count = Math.round(Number(countText));
    const weight = counting;
    counting = null;
    void changeGym({
      ...gym,
      plates: gym.plates.map((plate) =>
        plate.weight === weight
          ? { ...plate, count: countUnlimited ? null : count }
          : plate,
      ),
    });
  }
</script>

{#snippet collarIcon()}
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <rect x="5" y="7" width="7" height="12" rx="1.5" fill="currentColor" />
    <rect
      x="12"
      y="10"
      width="7"
      height="6"
      rx="1"
      fill="currentColor"
      opacity="0.6"
    />
    <rect x="8" y="3" width="2" height="4" fill="currentColor" />
    <rect x="8" y="3" width="9" height="2" rx="1" fill="currentColor" />
  </svg>
{/snippet}

{#snippet barGlyph()}
  <svg viewBox="0 0 48 24" width="48" height="24" aria-hidden="true">
    <rect x="0" y="10" width="12" height="4" fill="#a6abb2" />
    <rect x="12" y="4" width="4" height="16" rx="1" fill="#6c7178" />
    <rect x="16" y="8" width="32" height="8" rx="1.5" fill="#a6abb2" />
  </svg>
{/snippet}

<Dialog
  bind:open
  title={t("strength_plate_calculator")}
  disablePointerDismissal
  onOpenChange={(next: boolean) => {
    if (!next) onclose();
  }}
  class="plate-calculator"
>
  {#if view === "gyms"}
    <GymManager
      {store}
      editing={editGym}
      onback={() => {
        view = editGym ? "setup" : "calc";
        editGym = null;
      }}
    />
  {:else if view === "setup" && gym}
    <div class="view">
      <header class="head">
        <Button
          variant="ghost"
          shape="circle"
          aria-label={t("back")}
          onclick={() => (view = "calc")}><ArrowLeft size={20} /></Button
        >
        <h2>{t("strength_plates_setup")}</h2>
      </header>

      {#if sameUnit.length > 1}
        <Radio
          legend={t("strength_gyms")}
          appearance="segmented"
          orientation="horizontal"
          value={gym.id}
          onValueChange={(id: string) => {
            const next = gyms.find((one) => one.id === id);
            pickedBar = null;
            if (next) void changeGym({ ...next, active: true });
          }}
          options={sameUnit.map((one) => ({
            value: one.id,
            label: gymName(one),
          }))}
        />
      {/if}

      <section>
        <div class="section-head">
          <h3>{t("strength_bars")}</h3>
          <Button
            variant="ghost"
            size="sm"
            onclick={() => {
              editGym = gym.id;
              view = "gyms";
            }}>{t("edit")}</Button
          >
        </div>
        <div class="chips">
          <Radio
            appearance="segmented"
            orientation="horizontal"
            value={String(bar)}
            onValueChange={(next: string) => {
              pickedBar = Number(next);
              void changeGym({ ...gym, bar: Number(next) });
            }}
            options={gym.bars.map((one) => ({
              value: String(one),
              label: formatKg(one),
            }))}
          />
        </div>
      </section>

      <section>
        <div class="section-head">
          <h3>{t("strength_collars")}</h3>
          <Button
            variant="ghost"
            size="sm"
            onclick={() => {
              editGym = gym.id;
              view = "gyms";
            }}>{t("edit")}</Button
          >
        </div>
        <Radio
          appearance="segmented"
          orientation="horizontal"
          value={gym.collarOn ? "on" : "off"}
          onValueChange={(next: string) =>
            changeGym({ ...gym, collarOn: next === "on" })}
          options={[
            { value: "off", label: t("strength_collars_off") },
            { value: "on", label: formatKg(gym.collar) },
          ]}
        />
      </section>

      <section>
        <h3>{t("strength_plates_available")}</h3>
        <ul class="stock">
          {#each gym.plates as plate (plate.weight)}
            {@const look = plateLook(plate.weight, unit, plate.color)}
            <li>
              <button
                type="button"
                class="disc"
                style:background={look.fill}
                style:border-color={look.edge}
                style:color={look.text}
                aria-label={`${formatKg(plate.weight)} ${unitLabel}, ${t("strength_plate_count")}: ${plate.count ?? "∞"}`}
                onclick={() => openCount(plate.weight)}
                >{formatKg(plate.weight)}</button
              >
              <span class="times">× {plate.count ?? "∞"}</span>
            </li>
          {/each}
        </ul>
      </section>

      <section>
        <Radio
          legend={t("strength_plates_unit")}
          description={t("strength_plates_unit_hint")}
          appearance="segmented"
          orientation="horizontal"
          value={unit}
          onValueChange={(next: string) => switchUnit(next as WeightUnit)}
          options={[
            { value: "kg", label: unitName("kg") },
            { value: "lb", label: unitName("lb") },
          ]}
        />
      </section>
    </div>
  {:else}
    <div class="view">
      <header class="head calc-head">
        <span class="title" aria-hidden="true"
          >{t("strength_plate_calculator")}</span
        >
        <Button
          variant="ghost"
          shape="circle"
          aria-label={t("strength_plate_calculator_about")}
          aria-expanded={info}
          onclick={() => (info = !info)}><Info size={20} /></Button
        >
        <Button
          variant="ghost"
          shape="circle"
          aria-label={t("strength_gyms")}
          onclick={() => (view = "gyms")}><Warehouse size={20} /></Button
        >
        <Button
          variant="ghost"
          shape="circle"
          aria-label={t("close")}
          onclick={close}><X size={22} /></Button
        >
      </header>
      {#if info}<p class="info">{t("strength_plates_info")}</p>{/if}

      <section>
        <h3>{t("strength_plates_each_side")}</h3>
        <div class="stage">
          {#if gym}
            <Button
              variant={gym.collarOn ? "primary" : "ghost"}
              shape="square"
              size="sm"
              class="collar-toggle"
              aria-label={t("strength_collars_on_bar")}
              aria-pressed={gym.collarOn}
              onclick={() => changeGym({ ...gym, collarOn: !gym.collarOn })}
              >{@render collarIcon()}</Button
            >
          {/if}
          <BarbellDrawing
            {load}
            barKg={fromUnit(bar, unit)}
            {unit}
            colours={kit.colours}
            clip={kit.collars > 0}
            height={220}
          />
        </div>
        {#if gym}<button
            type="button"
            class="gym-line"
            onclick={() => (view = "setup")}
            >{gymName(gym)} · {unitLabel}</button
          >{/if}
      </section>

      <section>
        <div class="section-head">
          <h3>{t("strength_plates_summary")}</h3>
          {#if gym}<Button
              variant="ghost"
              shape="circle"
              aria-label={t("strength_plates_setup")}
              onclick={() => (view = "setup")}><Pencil size={18} /></Button
            >{/if}
        </div>
        <div class="summary">
          <ul class="parts">
            <li>
              <span class="label">{t("strength_bar")}</span>
              <span class="times">× 1</span>
              {@render barGlyph()}
              <span class="weight">{formatKg(bar)} {unitLabel}</span>
            </li>
            {#each load.perSide as plate (plate.weightKg)}
              {@const look = plateLook(
                plate.weightKg,
                unit,
                kit.colours[plate.weightKg],
              )}
              <li>
                <span class="label">{t("strength_plates_per_side")}</span>
                <span class="times">× {plate.count}</span>
                <span
                  class="disc small"
                  style:background={look.fill}
                  style:border-color={look.edge}
                  style:color={look.text}
                  aria-hidden="true"
                ></span>
                <span class="weight"
                  >{formatKg(plate.weightKg)} {unitLabel}</span
                >
              </li>
            {/each}
            {#if kit.collars > 0}
              <li>
                <span class="label">{t("strength_collars")}</span>
                <span class="times">× 1</span>
                <span class="collar-glyph">{@render collarIcon()}</span>
                <span class="weight">{formatKg(kit.collars)} {unitLabel}</span>
              </li>
            {/if}
          </ul>
          {#if load.shortKg > 0}
            <p class="short">
              <CircleAlert size={18} />
              {unit === "lb"
                ? t("strength_plates_short_lb", { lb: formatKg(load.shortKg) })
                : t("strength_plates_short", { kg: formatKg(load.shortKg) })}
            </p>
          {/if}
        </div>
      </section>

      <form
        class="apply"
        onsubmit={(event) => {
          event.preventDefault();
          onapply(kg, unit);
          close();
        }}
      >
        <div class="min-w-0 flex-1">
          <InputGroup size="lg" label={t("strength_weight")}>
            <InputGroup.Input
              inputmode="decimal"
              class="text-right text-xl font-semibold tabular-nums"
              bind:value={target}
            />
            <InputGroup.Addon align="end">{unitLabel}</InputGroup.Addon>
          </InputGroup>
        </div>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          class="h-11"
          disabled={kg < 0 || kg > 2000}>{t("strength_update_set")}</Button
        >
      </form>
    </div>
  {/if}
  {#if error}<Banner variant="error" text={error} class="mt-4" />{/if}
</Dialog>

{#if counting !== null}
  <Dialog
    open
    title={`${formatKg(counting)} ${unitLabel}`}
    onOpenChange={(next: boolean) => {
      if (!next) counting = null;
    }}
    class="plate-count p-5"
  >
    <form
      class="count-form"
      onsubmit={(event) => {
        event.preventDefault();
        saveCount();
      }}
    >
      <Input
        label={t("strength_plate_count")}
        inputmode="numeric"
        disabled={countUnlimited}
        bind:value={countText}
      />
      <Checkbox
        label={t("strength_plate_unlimited")}
        bind:checked={countUnlimited}
      />
      <div class="count-actions">
        <Button variant="secondary" onclick={() => (counting = null)}
          >{t("common_cancel")}</Button
        >
        <Button type="submit" variant="primary" disabled={!countValid}
          >{t("done")}</Button
        >
      </div>
    </form>
  </Dialog>
{/if}

<style>
  :global(.plate-calculator) {
    padding: 1.25rem 1.25rem 1.5rem;
  }
  /* The calculator draws its own heading row, with its buttons; Kumo's title stays as the dialog's name. */
  :global(.plate-calculator > [data-dialog-title]) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  :global(.plate-calculator > [data-dialog-title] + div) {
    margin-top: 0;
  }
  @media (min-width: 640px) {
    :global(.plate-calculator) {
      width: 38rem;
      max-height: calc(100dvh - 4rem);
      overflow-y: auto;
    }
  }
  @media (max-width: 639px) {
    :global(.plate-calculator) {
      top: 0;
      max-width: 100vw;
      height: 100dvh;
      max-height: 100dvh;
      border-radius: 0;
      overflow-y: auto;
    }
  }
  :global(.plate-count) {
    width: min(22rem, calc(100vw - 2rem));
  }
  .view {
    display: grid;
    gap: 1.25rem;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin-left: -0.5rem;
  }
  .calc-head {
    margin-left: 0;
  }
  .calc-head .title {
    flex: 1;
    font-size: 1.25rem;
    font-weight: 600;
  }
  h2 {
    font-size: 1.25rem;
    font-weight: 600;
  }
  h3 {
    margin-bottom: 0.5rem;
    font-size: 1rem;
    font-weight: 600;
  }
  .info {
    color: var(--text-color-kumo-subtle);
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .section-head h3 {
    margin-bottom: 0;
  }
  .stage {
    position: relative;
    display: flex;
    justify-content: center;
    padding: 1.5rem 0.75rem 1.25rem;
    overflow-x: auto;
    border: 1px solid var(--color-kumo-hairline);
    border-radius: 1rem;
    background: var(--color-kumo-elevated, var(--surface));
  }
  .stage :global(.collar-toggle) {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
  }
  .gym-line {
    margin-top: 0.5rem;
    color: var(--text-color-kumo-subtle);
    font-size: 0.875rem;
    cursor: pointer;
  }
  .gym-line:hover {
    color: var(--text-color-kumo-default);
    text-decoration: underline;
  }
  .summary {
    display: grid;
    gap: 0.75rem;
    padding: 1rem;
    border: 1px solid var(--color-kumo-hairline);
    border-radius: 1rem;
    background: var(--color-kumo-elevated, var(--surface));
  }
  .parts {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem 1.25rem;
  }
  .parts li {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 0.25rem;
    min-width: 3.5rem;
    font-variant-numeric: tabular-nums;
  }
  .parts .label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .times {
    color: var(--text-color-kumo-subtle);
    font-size: 0.875rem;
  }
  .weight {
    font-size: 0.875rem;
  }
  .parts li > :global(svg),
  .collar-glyph {
    height: 2.75rem;
    display: grid;
    place-items: center;
  }
  .short {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text-color-kumo-danger);
    font-weight: 600;
  }
  .stock {
    display: flex;
    gap: 0.75rem;
    overflow-x: auto;
    padding-bottom: 0.25rem;
  }
  .stock li {
    display: grid;
    justify-items: center;
    gap: 0.25rem;
  }
  .disc {
    display: grid;
    place-items: center;
    width: 3.25rem;
    height: 3.25rem;
    border: 2px solid;
    border-radius: 999px;
    font-size: 0.875rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .disc.small {
    width: 2.75rem;
    height: 2.75rem;
    cursor: default;
  }
  .chips {
    overflow-x: auto;
  }
  .apply {
    display: flex;
    gap: 0.75rem;
    align-items: end;
  }
  .count-form {
    display: grid;
    gap: 1rem;
  }
  .count-actions {
    display: flex;
    justify-content: end;
    gap: 0.5rem;
  }
</style>
