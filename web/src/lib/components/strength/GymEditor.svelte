<script lang="ts">
  import { ArrowLeft, Plus, Trash2, X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Input } from "kumo-svelte/components/input";
  import { InputGroup } from "kumo-svelte/components/input-group";
  import { gymName } from "#lib/gyms.svelte.ts";
  import { t } from "#lib/i18n.ts";
  import {
    formatKg,
    PLATE_PALETTE,
    plateLook,
    type Gym,
    type GymPlate,
  } from "#lib/strength.ts";

  /* One gym's name, plates, barbells and collar. Changes stay here until Back, which hands the gym over. */
  let {
    gym,
    canDelete,
    ondone,
    ondelete,
  }: {
    gym: Gym;
    /** False for the last gym in its unit, which has to stay. */
    canDelete: boolean;
    ondone: (gym: Gym) => void;
    ondelete: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let draft = $state<Gym>(structuredClone($state.snapshot(gym) as Gym));
  let palette = $state<number | null>(null);
  let newPlate = $state("");
  let newBar = $state("");
  const unit = $derived(
    t(draft.unit === "lb" ? "strength_unit_lb" : "strength_unit_kg"),
  );

  const parse = (text: string | number): number =>
    Number(String(text).replace(",", "."));

  function setPlate(weight: number, change: Partial<GymPlate>) {
    draft.plates = draft.plates.map((plate) =>
      plate.weight === weight ? { ...plate, ...change } : plate,
    );
  }

  function addPlate(event: SubmitEvent) {
    event.preventDefault();
    const weight = parse(newPlate);
    if (!(weight > 0 && weight <= 250)) return;
    if (!draft.plates.some((plate) => plate.weight === weight))
      draft.plates = [
        ...draft.plates,
        { weight, count: null, color: null },
      ].sort((a, b) => b.weight - a.weight);
    newPlate = "";
  }

  function addBar(event: SubmitEvent) {
    event.preventDefault();
    const weight = parse(newBar);
    if (!(weight > 0 && weight <= 100)) return;
    if (!draft.bars.includes(weight))
      draft.bars = [...draft.bars, weight].sort((a, b) => b - a);
    newBar = "";
  }

  const UNLIMITED = "∞";
  const back = () => ondone(draft);

  /** A click handler that takes [weight] off the gym's bars. */
  const removeBar = (weight: number) => () => {
    draft.bars = draft.bars.filter((bar) => bar !== weight);
    if (draft.bar === weight) draft.bar = draft.bars[0];
  };
</script>

<div class="editor">
  <header class="head">
    <Button variant="ghost" shape="circle" aria-label={t("back")} onclick={back}
      ><ArrowLeft size={20} /></Button
    >
    <h2>{t("strength_gym_edit")}</h2>
  </header>

  <Input
    label={t("strength_gym_name")}
    placeholder={gymName({ name: null, unit: draft.unit })}
    value={draft.name ?? ""}
    onValueChange={(value: string) => (draft.name = value.trim() || null)}
  />

  <section>
    <h3>{t("strength_plates_available")}</h3>
    <ul class="plates">
      {#each draft.plates as plate (plate.weight)}
        {@const look = plateLook(plate.weight, draft.unit, plate.color)}
        <li>
          <div class="plate-row">
            <button
              type="button"
              class="swatch"
              style:background={look.fill}
              style:border-color={look.edge}
              style:color={look.text}
              aria-label={`${t("strength_plate_colour")}: ${formatKg(plate.weight)} ${unit}`}
              aria-expanded={palette === plate.weight}
              onclick={() =>
                (palette = palette === plate.weight ? null : plate.weight)}
              >{formatKg(plate.weight)}</button
            >
            <span class="weight">{formatKg(plate.weight)} {unit}</span>
            <div class="count">
              <Input
                size="sm"
                inputmode="numeric"
                aria-label={`${t("strength_plate_count")}: ${formatKg(plate.weight)} ${unit}`}
                disabled={plate.count === null}
                value={plate.count === null ? "" : String(plate.count)}
                placeholder={UNLIMITED}
                onValueChange={(value: string) => {
                  const count = Math.round(parse(value));
                  if (Number.isFinite(count))
                    setPlate(plate.weight, {
                      count: Math.min(99, Math.max(0, count)),
                    });
                }}
              />
            </div>
            <Checkbox
              label={t("strength_plate_unlimited")}
              checked={plate.count === null}
              onCheckedChange={(checked: boolean) =>
                setPlate(plate.weight, { count: checked ? null : 2 })}
            />
            <Button
              variant="ghost"
              shape="square"
              size="sm"
              aria-label={`${t("strength_plate_remove")}: ${formatKg(plate.weight)} ${unit}`}
              onclick={() =>
                (draft.plates = draft.plates.filter(
                  ({ weight }) => weight !== plate.weight,
                ))}><Trash2 size={16} /></Button
            >
          </div>
          {#if palette === plate.weight}
            <div
              class="palette"
              role="group"
              aria-label={t("strength_plate_colour")}
            >
              <Button
                size="sm"
                variant={plate.color === null ? "primary" : "secondary"}
                onclick={() => setPlate(plate.weight, { color: null })}
                >{t("strength_plate_colour_default")}</Button
              >
              {#each PLATE_PALETTE as colour (colour)}
                <button
                  type="button"
                  class="dot"
                  class:picked={plate.color?.toLowerCase() ===
                    colour.toLowerCase()}
                  style:background={colour}
                  aria-label={colour}
                  aria-pressed={plate.color?.toLowerCase() ===
                    colour.toLowerCase()}
                  onclick={() => setPlate(plate.weight, { color: colour })}
                ></button>
              {/each}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    <form class="add" onsubmit={addPlate}>
      <InputGroup size="sm" aria-label={t("strength_plate_add")}>
        <InputGroup.Input inputmode="decimal" bind:value={newPlate} />
        <InputGroup.Addon align="end">{unit}</InputGroup.Addon>
      </InputGroup>
      <Button type="submit" size="sm" icon={Plus}
        >{t("strength_plate_add")}</Button
      >
    </form>
  </section>

  <section>
    <h3>{t("strength_bars")}</h3>
    <ul class="bars">
      {#each draft.bars as bar (bar)}
        <li>
          <span>{formatKg(bar)} {unit}</span>
          <Button
            variant="ghost"
            shape="square"
            size="xs"
            disabled={draft.bars.length <= 1}
            aria-label={t("strength_bar_remove", {
              weight: `${formatKg(bar)} ${unit}`,
            })}
            onclick={removeBar(bar)}><X size={14} /></Button
          >
        </li>
      {/each}
    </ul>
    <form class="add" onsubmit={addBar}>
      <InputGroup size="sm" aria-label={t("strength_bar_add")}>
        <InputGroup.Input inputmode="decimal" bind:value={newBar} />
        <InputGroup.Addon align="end">{unit}</InputGroup.Addon>
      </InputGroup>
      <Button type="submit" size="sm" icon={Plus}
        >{t("strength_bar_add")}</Button
      >
    </form>
  </section>

  <section>
    <h3>{t("strength_collars")}</h3>
    <div class="collar">
      <InputGroup size="sm" label={t("strength_collar_weight")}>
        <InputGroup.Input
          inputmode="decimal"
          value={formatKg(draft.collar)}
          onValueChange={(value: string) => {
            const weight = parse(value);
            if (weight >= 0 && weight <= 25) draft.collar = weight;
          }}
        />
        <InputGroup.Addon align="end">{unit}</InputGroup.Addon>
      </InputGroup>
    </div>
  </section>

  <div class="delete">
    <Button
      variant="secondary-destructive"
      icon={Trash2}
      disabled={!canDelete}
      onclick={ondelete}>{t("strength_gym_delete")}</Button
    >
    {#if !canDelete}<p class="hint">{t("strength_gym_last")}</p>{/if}
  </div>
</div>

<style>
  .editor {
    display: grid;
    gap: 1.5rem;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-left: -0.5rem;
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
  .plates {
    display: grid;
    border: 1px solid var(--color-kumo-hairline);
    border-radius: 0.75rem;
  }
  .plates li + li {
    border-top: 1px solid var(--color-kumo-hairline);
  }
  .plate-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) 4.5rem auto auto;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 0.5rem 0.5rem 0.75rem;
  }
  .swatch {
    display: grid;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    border: 2px solid;
    border-radius: 999px;
    font-size: 0.6875rem;
    font-weight: 700;
    cursor: pointer;
  }
  .weight {
    font-variant-numeric: tabular-nums;
  }
  .palette {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.75rem 0.75rem 3.75rem;
  }
  .dot {
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 999px;
    border: 2px solid transparent;
    box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.15);
    cursor: pointer;
  }
  .dot.picked {
    outline: 2px solid var(--color-kumo-brand, var(--accent));
    outline-offset: 2px;
  }
  .add {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    margin-top: 0.75rem;
    max-width: 22rem;
  }
  .bars {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .bars li {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.125rem 0.25rem 0.125rem 0.75rem;
    border: 1px solid var(--color-kumo-hairline);
    border-radius: 999px;
    font-variant-numeric: tabular-nums;
  }
  .collar {
    max-width: 12rem;
  }
  .delete {
    display: grid;
    justify-items: start;
    gap: 0.5rem;
  }
  .hint {
    color: var(--text-color-kumo-subtle);
  }
</style>
