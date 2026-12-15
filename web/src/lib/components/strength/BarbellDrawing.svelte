<script lang="ts">
  import {
    barbellSpec,
    plateColour,
    plateLooks,
    plateShape,
    type PlateLoad,
    type WeightUnit,
  } from "#lib/strength.ts";

  /* One end of the bar seen from the side, drawn in millimetres to the IWF drawing: a short piece of the
     shaft, the collar, then the sleeve at its full length with the plates heaviest first and, if there are
     any, the clip. The load is in [unit]; pound plates are drawn as the kilo plates they stand in for. */
  let {
    load,
    barKg = 20,
    height = 160,
    compact = false,
    unit = "kg",
  }: {
    load: PlateLoad;
    barKg?: number;
    height?: number;
    compact?: boolean;
    unit?: WeightUnit;
  } = $props();

  const spec = $derived(barbellSpec(barKg));
  const plates = $derived(
    load.perSide.flatMap((plate) =>
      Array.from({ length: plate.count }, () =>
        plateLooks(plate.weightKg, unit),
      ),
    ),
  );
  // Only a stub of the shaft is shown, so the sleeve and plates get the room.
  const shaft = $derived(compact ? 40 : 110);
  const sleeveStart = $derived(shaft + spec.collarWidth);
  const gap = 3;
  const layout = $derived.by(() => {
    let x = sleeveStart + gap;
    return plates.map((weightKg) => {
      const shape = plateShape(weightKg);
      const item = { weightKg, x, width: shape.width, height: shape.height };
      x += shape.width + gap;
      return item;
    });
  });
  const platesEnd = $derived(
    layout.length === 0
      ? sleeveStart + gap
      : layout.at(-1)!.x + layout.at(-1)!.width + gap,
  );
  const clip = 40;
  // The sleeve keeps its real length; a load too wide for it still gets drawn, past the end.
  const width = $derived(
    Math.max(sleeveStart + spec.sleeveLength, platesEnd + clip + 10),
  );
  const viewHeight = 490;
  const mid = viewHeight / 2;
</script>

<svg
  viewBox="0 0 {width} {viewHeight}"
  style:height="{height}px"
  style:width="{(height * width) / viewHeight}px"
  class="barbell"
  aria-hidden="true"
>
  <rect
    x="0"
    y={mid - spec.shaftDiameter / 2}
    width={shaft}
    height={spec.shaftDiameter}
    class="steel"
  />
  <rect
    x={sleeveStart}
    y={mid - spec.sleeveDiameter / 2}
    width={width - sleeveStart}
    height={spec.sleeveDiameter}
    rx="4"
    class="steel"
  />
  <rect
    x={shaft}
    y={mid - spec.collarDiameter / 2}
    width={spec.collarWidth}
    height={spec.collarDiameter}
    rx="6"
    class="steel-dark"
  />
  {#each layout as plate, index (index)}
    {@const colour = plateColour(plate.weightKg)}
    <rect
      x={plate.x}
      y={mid - plate.height / 2}
      width={plate.width}
      height={plate.height}
      rx="6"
      fill={colour.fill}
      stroke={colour.edge}
      stroke-width="4"
    />
  {/each}
  <!-- An empty bar has nothing for a clip to hold. -->
  {#if layout.length}
    <rect
      x={platesEnd}
      y={mid - 44}
      width={clip}
      height="88"
      rx="8"
      class="steel-dark"
    />
  {/if}
</svg>

<style>
  .barbell {
    display: block;
    max-width: 100%;
  }
  .steel {
    fill: #a6abb2;
  }
  .steel-dark {
    fill: #6c7178;
  }
</style>
