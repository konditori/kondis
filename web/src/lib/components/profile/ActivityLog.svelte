<script lang="ts">
  import { Trophy } from "@lucide/svelte";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { activityListPreload } from "#lib/activity-list-preload.ts";
  import { sportIcon } from "#lib/activity-types.ts";
  import type { ActivityTypeSettingsOutput } from "#lib/api.ts";
  import { activityName } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    dayLabel,
    groupByMonth,
    logRow,
    monthLabel,
    monthTotalsText,
    type LogEntry,
    type MonthSummary,
  } from "#lib/profile-log.ts";
  import type { Activity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";

  let {
    activities,
    totals,
    activityTypes,
    unitSystem,
    timeZone,
  }: {
    activities: Activity[];
    totals: Map<string, MonthSummary>;
    activityTypes: ActivityTypeSettingsOutput[];
    unitSystem: UnitSystem;
    timeZone: string;
  } = $props();

  // The time zone is the browser's, so an entry stays right for as long as the log is shown.
  const entries = new WeakMap<Activity, LogEntry>();
  const months = $derived(groupByMonth(activities, timeZone, entries));
</script>

<section
  class="grid gap-8"
  aria-label={t("profile_log")}
  data-sveltekit-preload-code="hover"
  data-sveltekit-preload-data={activityListPreload()}
>
  {#each months as month (month.key)}
    {@const summary = totals.get(month.key)}
    <section class="grid gap-3" aria-labelledby={`month-${month.key}`}>
      <header
        class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1"
      >
        <h2 id={`month-${month.key}`} class="text-lg font-semibold">
          {monthLabel(month.key)}
        </h2>
        {#if summary}
          <ul
            class="flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-kumo-subtle tabular-nums"
            data-testid="month-totals"
          >
            {#each monthTotalsText(summary, unitSystem) as total}
              <li>{total}</li>
            {/each}
          </ul>
        {/if}
      </header>
      <!-- One set of columns per month, shared by its rows, so the numbers line up down the card. The edge columns
           include the row padding, which a subgrid row takes out of its first and last tracks. -->
      <LayerCard
        class="grid grid-cols-[3rem_1.25rem_minmax(0,1fr)_auto] gap-x-3 divide-y divide-kumo-hairline sm:grid-cols-[3.5rem_1.25rem_minmax(0,1fr)_6rem_5rem_7.5rem_3.5rem]"
      >
        {#each month.entries as { activity, local } (activity.id)}
          {@const row = logRow(activity, activityTypes, unitSystem)}
          {@const day = dayLabel(local)}
          {@const Icon = sportIcon(activity.sport)}
          <a
            class="col-span-full grid grid-cols-subgrid items-center px-3 py-2.5 hover:bg-kumo-tint sm:px-4"
            href={`/activities/${activity.id}`}
            data-testid="log-row"
          >
            <time
              class="grid justify-items-center leading-tight"
              datetime={activity.startedAt}
            >
              <span class="text-xs text-kumo-subtle">{day.weekday}</span>
              <span class="text-lg font-semibold tabular-nums">{day.day}</span>
            </time>
            <span class="grid place-items-center text-kumo-subtle">
              <Icon size={18} aria-label={t(activity.sport)} />
            </span>
            <span class="grid min-w-0">
              <strong class="truncate text-base font-medium"
                >{activityName(activity)}</strong
              >
              {#if row.detail}<span
                  class="truncate text-sm text-kumo-subtle tabular-nums"
                  >{row.detail}</span
                >{/if}
              <span
                class="flex flex-wrap gap-x-3 text-sm text-kumo-subtle tabular-nums sm:hidden"
              >
                {#each row.stats.filter(Boolean) as stat}<span>{stat}</span
                  >{/each}
              </span>
            </span>
            {#each row.stats as stat}
              <span
                class="text-right text-base whitespace-nowrap tabular-nums max-sm:hidden"
                >{stat}</span
              >
            {/each}
            <span
              class="flex items-center justify-end gap-0.5 text-sm font-semibold text-medal-gold tabular-nums"
            >
              {#if row.records > 0}
                <Trophy size={14} aria-hidden="true" />
                <span class="sr-only"
                  >{row.records === 1
                    ? t("profile_records_count_one")
                    : t("profile_records_count", { count: row.records })}</span
                >
                <span aria-hidden="true">{row.records}</span>
              {/if}
            </span>
          </a>
        {/each}
      </LayerCard>
    </section>
  {/each}
</section>
