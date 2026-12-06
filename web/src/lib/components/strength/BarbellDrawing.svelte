<script lang="ts">
  import { plateColour, plateShape, type PlateLoad } from "#lib/strength.ts";

  /* One sleeve seen from the side: bar stub, collar stop, the plates heaviest first, then the clip. */
  let {
    load,
    height = 160,
    compact = false,
  }: { load: PlateLoad; height?: number; compact?: boolean } = $props();

  const plates = $derived(
    load.perSide.flatMap((plate) =>
      Array.from({ length: plate.count }, () => plate.weightKg),
    ),
  );
  const gap = 1.5;
  const stub = $derived(compact ? 10 : 60);
  const stop = 6;
  const layout = $derived.by(() => {
    let x = stub + stop + 2;
    return plates.map((weightKg) => {
      const shape = plateShape(weightKg);
      const item = { weightKg, x, ...shape };
      x += shape.width + gap;
      return item;
    });
  });
  const platesEnd = $derived(
    layout.length === 0
      ? stub + stop + 2
      : layout.at(-1)!.x + layout.at(-1)!.width + gap,
  );
  // The sleeve stops just past the clip; the long part is the shaft on the left, toward the middle of the bar.
  const clip = 8;
  const tail = 6;
  const width = $derived(platesEnd + clip + tail);
  const mid = 50;
</script>

<svg
  viewBox="0 0 {width} 100"
  style:height="{height}px"
  style:width="{(height * width) / 100}px"
  class="barbell"
  aria-hidden="true"
>
  <!-- bar and sleeve -->
  <rect x="0" y={mid - 3} width={stub} height="6" rx="1" class="steel" />
  <rect
    x={stub}
    y={mid - 11}
    width={stop}
    height="22"
    rx="1.5"
    class="steel-dark"
  />
  <rect
    x={stub + stop}
    y={mid - 4.5}
    width={width - stub - stop}
    height="9"
    rx="2"
    class="steel"
  />
  {#each layout as plate, index (index)}
    {@const colour = plateColour(plate.weightKg)}
    {@const h = 92 * plate.height}
    <rect
      x={plate.x}
      y={mid - h / 2}
      width={plate.width}
      height={h}
      rx="1.5"
      fill={colour.fill}
      stroke={colour.edge}
      stroke-width="1"
    />
  {/each}
  <!-- clip -->
  <rect
    x={platesEnd}
    y={mid - 9}
    width={clip}
    height="18"
    rx="2"
    class="steel-dark"
  />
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
