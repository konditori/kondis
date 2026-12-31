<script lang="ts" module>
  /** The text colour of a medal: gold, silver or bronze for places 1, 2 and 3. */
  export function medalText(rank: number): string {
    return rank === 1
      ? "text-medal-gold"
      : rank === 2
        ? "text-medal-silver"
        : "text-medal-bronze";
  }

  /** The same colour as a CSS value, for styles, SVG and map markers. */
  export function medalColour(rank: number): string {
    return rank === 1
      ? "var(--medal-gold)"
      : rank === 2
        ? "var(--medal-silver)"
        : "var(--medal-bronze)";
  }
</script>

<script lang="ts">
  import { Medal } from "@lucide/svelte";

  /* A small medal beside an effort, in the colour of its place, such as "All time" or a year. */
  let {
    rank,
    label,
    description,
  }: {
    rank: number;
    label: string;
    /** What the medal means, read in place of `label` by screen readers. */
    description?: string;
  } = $props();
</script>

<span
  class={[
    "inline-flex items-center gap-1 rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium",
    medalText(rank),
  ]}
  ><Medal size={13} />
  {#if description}<span aria-hidden="true">{label}</span><span class="sr-only"
      >{description}</span
    >{:else}{label}{/if}</span
>
