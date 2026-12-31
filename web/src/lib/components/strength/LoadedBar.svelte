<script lang="ts">
  import { cubicIn, cubicOut } from "svelte/easing";
  import { prefersReducedMotion } from "svelte/motion";
  import { fly } from "svelte/transition";
  import {
    barbellSpec,
    drawnLoad,
    plateColour,
    type WeightUnit,
  } from "#lib/strength.ts";

  /* A whole barbell across the card, to scale, with a set loaded on it and the set written between the
     plates: the lift over the shaft, the weight under it. When the next set is another weight, the plates
     that differ slide off the ends and the new ones slide on. */
  let {
    weightKg,
    barKg,
    unit,
    lift,
    set,
  }: {
    /** At least the weight of the bar. */
    weightKg: number;
    barKg: number;
    /** The plates to load it with. */
    unit: WeightUnit;
    lift: string;
    set: string;
  } = $props();

  // Between the collars, the same on the men's and the women's bar.
  const SHAFT = 1310;
  // Room for the 450 mm plates and their edges.
  const HEIGHT = 460;
  const OFF = 220;

  const spec = $derived(barbellSpec(barKg));
  const load = $derived(drawnLoad(weightKg, barKg, unit));
  const sleeveEnd = $derived(
    Math.max(spec.collarWidth + spec.sleeveLength, (load?.end ?? 0) + 40),
  );
  // Never less than the men's bar, so plates stay the same size when the bar changes.
  const width = $derived(SHAFT + 2 * Math.max(sleeveEnd, 445));
  const still = $derived(prefersReducedMotion.current);
</script>

<div class="relative">
  <svg
    class="block w-full"
    viewBox="{-width / 2} {-HEIGHT / 2} {width} {HEIGHT}"
    aria-hidden="true"
  >
    <rect
      x={-SHAFT / 2}
      y={-spec.shaftDiameter / 2}
      width={SHAFT}
      height={spec.shaftDiameter}
      class="steel"
    />
    {#each [1, -1] as side (side)}
      <g transform="scale({side} 1) translate({SHAFT / 2} 0)">
        <rect
          x="0"
          y={-spec.sleeveDiameter / 2}
          width={sleeveEnd}
          height={spec.sleeveDiameter}
          rx="6"
          class="steel"
        />
        <rect
          x="0"
          y={-spec.collarDiameter / 2}
          width={spec.collarWidth}
          height={spec.collarDiameter}
          rx="6"
          class="steel-dark"
        />
        {#each load?.plates ?? [] as plate, index (`${index}:${plate.looks}`)}
          {@const colour = plateColour(plate.looks)}
          <rect
            class="plate"
            class:plate-black={plate.looks >= 2.5 && plate.looks < 5}
            x={plate.x}
            y={-plate.height / 2}
            width={plate.width}
            height={plate.height}
            rx="8"
            fill={colour.fill}
            stroke={colour.edge}
            stroke-width="5"
            in:fly={{
              x: OFF,
              duration: still ? 0 : 450,
              delay: still ? 0 : 250 + index * 90,
              easing: cubicOut,
            }}
            out:fly={{ x: OFF, duration: still ? 0 : 250, easing: cubicIn }}
          />
        {/each}
      </g>
    {/each}
  </svg>
  <p
    class="absolute inset-y-0 left-1/2 grid -translate-x-1/2 grid-rows-2 justify-items-center text-center"
    style:width="{(100 * (SHAFT - 60)) / width}%"
  >
    <span
      class="max-w-full self-end truncate pb-1.5 text-base leading-snug text-kumo-subtle sm:pb-2.5"
      >{lift}</span
    >
    <strong
      class="pt-1.5 text-xl leading-7 font-semibold whitespace-nowrap tabular-nums text-kumo-default sm:pt-2.5 sm:text-2xl"
      >{set}</strong
    >
  </p>
</div>

<style>
  .steel {
    fill: #a6abb2;
  }
  .steel-dark {
    fill: #6c7178;
  }
  /* The black change plate would vanish into a dark card without a lighter rim. */
  :global([data-theme="dark"]) .plate-black {
    stroke: #8a8f96;
  }
</style>
