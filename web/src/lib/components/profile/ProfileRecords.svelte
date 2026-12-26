<script lang="ts">
  import type { ProfileRecordsDtoOutput } from "@kondis/sdk";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { distance, effortDuration } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    formatStrengthEstimate,
    formatStrengthWeight,
  } from "#lib/strength.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import { onMount } from "svelte";

  let {
    records,
    own,
    unitSystem,
  }: {
    records: ProfileRecordsDtoOutput;
    own: boolean;
    unitSystem: UnitSystem;
  } = $props();

  // Written once the page has hydrated: in the language and time zone of the browser, which the server does not know.
  let dateFormat = $state.raw<Intl.DateTimeFormat>();
  onMount(() => {
    dateFormat = new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  });
  const day = (startedAt: string) =>
    dateFormat?.format(new Date(startedAt)) ?? "\u00a0";

  type Tile = {
    key: string;
    label: string;
    value: string;
    caption: string;
    href: string | null;
  };

  const tiles = $derived<Tile[]>([
    ...(records.run5k
      ? [
          {
            key: "run5k",
            label: t("profile_fastest_5k"),
            value: effortDuration(records.run5k.value),
            caption: day(records.run5k.startedAt),
            href: own
              ? "/best-efforts/run/5k"
              : `/activities/${records.run5k.activityId}`,
          },
        ]
      : []),
    ...(records.longestRide
      ? [
          {
            key: "longestRide",
            label: t("profile_longest_ride"),
            value: distance(records.longestRide.value, unitSystem),
            caption: day(records.longestRide.startedAt),
            href: own
              ? "/best-efforts/ride/longest_ride"
              : `/activities/${records.longestRide.activityId}`,
          },
        ]
      : []),
    ...records.lifts.flatMap(({ exercise, e1rm }) =>
      e1rm
        ? [
            {
              key: exercise.id,
              label: exercise.name,
              value: t("strength_e1rm_value", {
                value: formatStrengthEstimate(e1rm.value, unitSystem),
              }),
              caption: t("strength_weight_times_reps", {
                weight: formatStrengthWeight(e1rm.weightKg, unitSystem),
                reps: e1rm.reps,
              }),
              href: own ? `/best-efforts/strength/${exercise.id}` : null,
            },
          ]
        : [],
    ),
  ]);
</script>

<section class="grid gap-3" aria-labelledby="profile-records">
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <h2 id="profile-records" class="text-lg font-semibold">
      {t("profile_records")}
    </h2>
    {#if own}
      <a class="font-medium text-kumo-link" href="/best-efforts"
        >{t("profile_all_best_efforts")}</a
      >
    {/if}
  </div>
  {#if tiles.length}
    <LayerCard
      class="grid grid-cols-2 divide-kumo-hairline max-sm:[&>*:nth-child(n+3)]:border-t sm:grid-cols-[repeat(var(--tiles),minmax(0,1fr))] sm:divide-x"
      style={`--tiles: ${tiles.length}`}
    >
      {#each tiles as tile (tile.key)}
        <svelte:element
          this={tile.href ? "a" : "div"}
          href={tile.href}
          class={[
            "grid min-w-0 content-start gap-0.5 border-kumo-hairline px-4 py-3 max-sm:even:border-l",
            tile.href && "hover:bg-kumo-tint",
          ]}
          data-testid="profile-record"
        >
          <span class="truncate text-sm text-kumo-subtle">{tile.label}</span>
          <strong class="text-xl font-semibold whitespace-nowrap tabular-nums"
            >{tile.value}</strong
          >
          <span class="text-sm text-kumo-subtle tabular-nums"
            >{tile.caption}</span
          >
        </svelte:element>
      {/each}
    </LayerCard>
  {:else}
    <p class="text-base text-kumo-subtle">{t("profile_no_records")}</p>
  {/if}
</section>
