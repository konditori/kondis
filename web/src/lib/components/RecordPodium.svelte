<script lang="ts">
  import { ChevronRight, Medal } from "@lucide/svelte";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { medalText } from "#lib/components/MedalChip.svelte";

  /* The best three efforts, best first, each a card linking to its activity. The best is ringed in gold. */
  let {
    entries,
  }: {
    entries: {
      key: string;
      /** 1, 2 or 3: the medal's colour. */
      rank: number;
      title: string;
      value: string;
      /** The value's unit, set smaller after it, such as min/km. */
      unit?: string;
      /** A second figure beside the value, such as the time a run took. */
      detail?: string;
      name: string;
      date: string;
      href: string;
    }[];
  } = $props();
</script>

<div class="grid gap-3 sm:grid-cols-3">
  {#each entries as entry, index (entry.key)}
    <LayerCard
      as="a"
      href={entry.href}
      class={`group relative grid gap-3 px-5 pt-4 pb-5 hover:ring-kumo-interact ${index === 0 ? "sm:ring-2 sm:ring-(--medal-gold)" : ""}`}
    >
      <span
        class="flex items-center gap-1.5 pr-6 text-base font-semibold {medalText(
          entry.rank,
        )}"><Medal class="shrink-0" size={18} />{entry.title}</span
      >
      {#if entry.detail || entry.unit}
        <span class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <strong
            class="text-4xl leading-none font-semibold tabular-nums text-kumo-default"
            >{entry.value}{#if entry.unit}<span class="ml-1 text-xl"
                >{entry.unit}</span
              >{/if}</strong
          >
          {#if entry.detail}<span class="text-lg text-kumo-subtle tabular-nums"
              >{entry.detail}</span
            >{/if}
        </span>
      {:else}
        <strong
          class="text-4xl leading-none font-semibold tabular-nums text-kumo-default"
          >{entry.value}</strong
        >
      {/if}
      <span class="grid gap-0.5">
        <span class="truncate text-base font-medium">{entry.name}</span>
        <span class="text-base text-kumo-subtle">{entry.date}</span>
      </span>
      <ChevronRight
        class="absolute top-4 right-4 text-kumo-subtle group-hover:text-kumo-default"
        size={18}
      />
    </LayerCard>
  {/each}
</div>
