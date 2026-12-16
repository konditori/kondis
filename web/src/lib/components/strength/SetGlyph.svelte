<script lang="ts">
  import {
    barbellSpec,
    LB_DRAWN_PLATES,
    lbBar,
    loadPlates,
    plateColour,
    plateLooks,
    plateShape,
    toUnit,
    type WeightUnit,
  } from "#lib/strength.ts";

  /* One set drawn the way it looked in the gym. A barbell set is the loaded end of the bar, plates
     heaviest first, a dumbbell set is a dumbbell, and anything else is a column as tall as its share of
     the lift's heaviest set. A set with no weight draws nothing. A parent can size it through
     --set-glyph-height. A set in pounds is loaded with pound plates on a pound bar. */
  let {
    weightKg,
    equipment,
    barKg,
    heaviestKg,
    height = 58,
    unit = "kg",
  }: {
    weightKg: number | null;
    equipment: string | null;
    barKg: number | null;
    heaviestKg: number;
    height?: number;
    unit?: WeightUnit;
  } = $props();

  // Full competition sets of plates, so any weight a gym can load draws the way it was loaded.
  const PLATES = [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5, 0.25].map(
    (plate) => ({ weightKg: plate, count: 20 }),
  );

  const VIEW_HEIGHT = 470;
  const MID = VIEW_HEIGHT / 2;
  // Drawn to the IWF bar drawing, plates and sleeve at their real size. The collar and sleeve are as thick
  // on the women's bar as on the men's.
  const SPEC = barbellSpec(20);
  const COLLAR = { width: SPEC.collarWidth, height: SPEC.collarDiameter };
  const SLEEVE = SPEC.sleeveDiameter;
  const GAP = 3;

  const drawing = $derived.by(() => {
    const kg = weightKg ?? 0;
    if (kg <= 0) return null;
    if (equipment === "dumbbell") return { kind: "dumbbell" as const };
    const bar = barKg === null ? null : unit === "lb" ? lbBar(barKg) : barKg;
    const weight = toUnit(kg, unit);
    if (bar !== null && weight >= bar - 0.001) {
      const load = loadPlates(
        weight,
        bar,
        unit === "lb" ? LB_DRAWN_PLATES : PLATES,
      );
      if (load.shortKg < 0.001) {
        let x = COLLAR.width + GAP;
        const plates = load.perSide.flatMap((plate) =>
          Array.from({ length: plate.count }, () => {
            const looks = plateLooks(plate.weightKg, unit);
            const shape = plateShape(looks);
            const item = {
              x,
              width: shape.width,
              height: shape.height,
              weightKg: looks,
            };
            x += item.width + GAP;
            return item;
          }),
        );
        // The whole sleeve, so every set of a lift is drawn on the same bar; a load too wide for it
        // still gets drawn, past the end.
        return {
          kind: "plates" as const,
          width: Math.max(
            COLLAR.width + barbellSpec(barKg ?? 20).sleeveLength,
            x + 40,
          ),
          plates,
        };
      }
    }
    return {
      kind: "column" as const,
      share: heaviestKg > 0 ? Math.max(0.18, kg / heaviestKg) : 1,
    };
  });

  const viewWidth = $derived(
    drawing?.kind === "plates"
      ? drawing.width
      : drawing?.kind === "dumbbell"
        ? 520
        : 150,
  );
</script>

{#if drawing}
  <svg
    class="set-glyph"
    viewBox="0 0 {viewWidth} {VIEW_HEIGHT}"
    style:height="var(--set-glyph-height, {height}px)"
    style:aspect-ratio="{viewWidth} / {VIEW_HEIGHT}"
    aria-hidden="true"
  >
    {#if drawing.kind === "plates"}
      <rect
        x="0"
        y={MID - SLEEVE / 2}
        width={drawing.width}
        height={SLEEVE}
        rx="8"
        class="steel"
      />
      <rect
        x="0"
        y={MID - COLLAR.height / 2}
        width={COLLAR.width}
        height={COLLAR.height}
        rx="8"
        class="steel-dark"
      />
      {#each drawing.plates as plate, index (index)}
        {@const colour = plateColour(plate.weightKg)}
        <rect
          x={plate.x}
          y={MID - plate.height / 2}
          width={plate.width}
          height={plate.height}
          rx="10"
          fill={colour.fill}
          stroke={colour.edge}
          stroke-width="10"
          class:plate-black={plate.weightKg >= 2.5 && plate.weightKg < 5}
        />
      {/each}
    {:else if drawing.kind === "dumbbell"}
      <rect
        x="120"
        y={MID - 28}
        width="280"
        height="56"
        rx="14"
        class="steel"
      />
      <rect
        x="40"
        y={MID - 120}
        width="100"
        height="240"
        rx="30"
        class="iron"
      />
      <rect
        x="380"
        y={MID - 120}
        width="100"
        height="240"
        rx="30"
        class="iron"
      />
    {:else}
      <rect
        x="15"
        y={VIEW_HEIGHT - 450 * drawing.share - 10}
        width="120"
        height={450 * drawing.share}
        rx="24"
        class="iron"
      />
    {/if}
  </svg>
{/if}

<style>
  .set-glyph {
    display: block;
    flex-shrink: 0;
  }
  .steel {
    fill: #a6abb2;
  }
  .steel-dark {
    fill: #6c7178;
  }
  .iron {
    fill: #4a4e55;
  }
  /* The black change plate would vanish into a dark card without a lighter rim. */
  :global([data-theme="dark"]) .plate-black {
    stroke: #8a8f96;
  }
  :global([data-theme="dark"]) .iron {
    fill: #8a8f96;
  }
</style>
