<script lang="ts">
  import { Medal, Trophy } from "@lucide/svelte";
  import { ordinal } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";

  /* A trophy for a lift that set an all-time record in the workout, else a medal for a top-three heaviest
     set of the year, coloured like the running and riding medals. With `labelled` the words show too. */
  let {
    record,
    yearRank,
    year,
    labelled = false,
    size = 16,
    class: className = "",
  }: {
    record: boolean;
    yearRank: number | null;
    year: number;
    labelled?: boolean;
    size?: number;
    class?: string;
  } = $props();

  const rank = $derived(record ? 1 : yearRank);
  const label = $derived(
    record
      ? t("strength_record")
      : yearRank === 1
        ? t("strength_year_medal", { year })
        : yearRank
          ? t("strength_year_medal_ranked", { rank: ordinal(yearRank), year })
          : "",
  );
</script>

{#if rank}
  <span
    class={[
      "inline-flex shrink-0 items-center gap-1.5",
      className,
      rank === 1
        ? "text-medal-gold"
        : rank === 2
          ? "text-medal-silver"
          : "text-medal-bronze",
    ]}
    role={labelled ? undefined : "img"}
    title={labelled ? undefined : label}
    aria-label={labelled ? undefined : label}
  >
    {#if record}
      <Trophy
        {size}
        strokeWidth={2}
        class="fill-[color-mix(in_oklch,currentColor_35%,transparent)]"
        aria-hidden="true"
      />
    {:else}
      <Medal {size} strokeWidth={2} aria-hidden="true" />
    {/if}
    {#if labelled}<span class="text-sm font-medium text-kumo-default"
        >{label}</span
      >{/if}
  </span>
{/if}
