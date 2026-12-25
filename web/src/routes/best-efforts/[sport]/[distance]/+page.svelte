<script lang="ts">
  import {
    Award,
    CalendarCheck,
    ChevronRight,
    ChevronsUpDown,
    CloudOff,
    Timer,
    Trophy,
  } from "@lucide/svelte";
  import { goto, invalidate, snapshot } from "$app/navigation";
  import { onDestroy } from "svelte";
  import { activityListPreload } from "#lib/activity-list-preload.ts";
  import { coalesce } from "#lib/coalesce.ts";
  import {
    bestEffortLabel,
    bestEffortTick,
    bestEffortTickScale,
  } from "#lib/best-efforts.ts";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { DropdownMenu } from "kumo-svelte/components/dropdown-menu";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import BestEffortChart from "#lib/components/BestEffortChart.svelte";
  import BestEffortTabs from "#lib/components/BestEffortTabs.svelte";
  import MedalChip from "#lib/components/MedalChip.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import RecordPodium from "#lib/components/RecordPodium.svelte";
  import {
    activityName,
    bestEffortValue,
    duration,
    pace,
  } from "#lib/format.ts";
  import { onNearEnd } from "#lib/near-end.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  const history = $derived(data.history);
  const eventsUrl = $derived(data.eventsUrl);

  // An import ranks many activities in a row, so reload the history at most every few seconds.
  const refresh = coalesce(() => invalidate("kondis:best-efforts"), 3000);
  onDestroy(refresh.cancel);
  $effect(() => {
    if (!eventsUrl) return;
    return subscribeToActivityEvents(
      eventsUrl,
      ({ type, activity }) => {
        if (type !== "activity.best-efforts.available") return;
        // An activity in the history can also have lost its effort of this type.
        if (
          !history ||
          activity.bestEfforts?.some(
            (effort) => effort.type === history.type,
          ) ||
          history.efforts.some(({ activityId }) => activityId === activity.id)
        )
          refresh.schedule();
      },
      () => {},
    );
  });
  const label = $derived(history ? bestEffortLabel(history.type) : "");
  const podium = $derived(
    history
      ? history.efforts
          .filter((effort) => effort.overallRank <= 3)
          .toSorted((a, b) => a.overallRank - b.overallRank)
      : [],
  );

  /* A long history has thousands of efforts, so only the latest are listed until the end of the list comes
     near. Each type of effort starts over. */
  const pageSize = 50;
  const historyKey = $derived(`${history?.sport}/${history?.type}`);
  let shown = $derived.by(() => {
    void historyKey;
    return pageSize;
  });
  const recentEfforts = $derived(
    history ? history.efforts.slice(-shown).reverse() : [],
  );
  const moreEfforts = $derived(
    history !== null && history.efforts.length > shown,
  );
  let listEnd = $state<HTMLElement | null>(null);
  const showMore = () => (shown += pageSize);
  $effect(() => {
    void shown;
    if (listEnd) return onNearEnd(listEnd, showMore);
  });

  // Back from an activity, the list is as long as it was and at the same place.
  snapshot({
    id: "best-effort-history",
    capture: () => ({ shown, scrollY }),
    restore: (value) => {
      shown = value.shown;
      // SvelteKit has already scrolled, but the list was too short to reach that far until its rows are back.
      requestAnimationFrame(() =>
        scrollTo({ top: value.scrollY, behavior: "instant" }),
      );
    },
  });

  const medalNames = ["Gold", "Silver", "Bronze"];
  const sportName = $derived(history?.sport === "ride" ? "Cycling" : "Running");
  const activityNoun = $derived(history?.sport === "ride" ? "rides" : "runs");
  const optionGroups = $derived(
    history
      ? Object.entries(
          Object.groupBy(history.options, ({ valueKind }) => valueKind),
        )
      : [],
  );
  const optionGroupLabels = {
    distance: "Longest ride",
    elevation: "Elevation",
    duration: "Distance",
    power: "Power",
  };

  /* The chart's efforts, each keyed to its row in the history so the two can follow each other. */
  let historyList = $state<HTMLElement | null>(null);
  const chartEfforts = $derived(
    history
      ? history.efforts.map((effort) => ({
          key: effort.activityId,
          startedAt: effort.startedAt,
          value: effort.value,
          overallRank: effort.overallRank,
          yearRank: effort.yearRank,
          href: `/activities/${effort.activityId}`,
          name: activityName({
            name: effort.activityName,
            sport: effort.sport,
          }),
          detail: secondaryValue(effort) || undefined,
        }))
      : [],
  );

  /** Lists more of the efforts down to `activityId`, which the chart has been moved to. The chart asks again
      until its row is there, so a long way takes a few frames instead of holding up the page. */
  function showRow(activityId: string) {
    if (!history) return;
    const index = history.efforts.findIndex(
      (effort) => effort.activityId === activityId,
    );
    if (index >= 0 && history.efforts.length - index > shown)
      shown += 4 * pageSize;
  }

  // Kept, because making a formatter costs far more than using one and every row has a date.
  const dates = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  function selectEffort(type: string) {
    if (history) void goto(`/best-efforts/${history.sport}/${type}`);
  }

  function secondaryValue(
    effort: NonNullable<typeof history>["efforts"][number],
  ): string {
    if (!history) return "";
    if (history.valueKind === "duration" && history.distance) {
      return pace(history.distance / effort.value, data.unitSystem);
    }
    if (history.valueKind === "distance") return duration(effort.elapsedTime);
    return "";
  }
</script>

<svelte:head><title>{t("best_efforts")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("best_efforts")}
    description={t("best_efforts_progress", { activities: activityNoun })}
  >
    {#snippet lead()}
      <BestEffortTabs current={history?.sport ?? null} />
    {/snippet}
    {#snippet actions()}
      {#if history}
        <!-- A menu rather than Kumo Select, because the efforts sit under group headings and Select has no groups. -->
        <div class="grid gap-1.5">
          <span
            id="effort-distance-label"
            class="text-base font-medium text-kumo-subtle">{t("effort")}</span
          >
          <DropdownMenu>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  id="effort-distance"
                  class="min-w-40 justify-between"
                  aria-labelledby="effort-distance-label effort-distance"
                  >{bestEffortLabel(history.type)}<ChevronsUpDown
                    class="text-kumo-subtle"
                    size={16}
                  /></Button
                >
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content side="bottom" align="end">
              <DropdownMenu.RadioGroup
                value={history.type}
                onValueChange={selectEffort}
              >
                {#each optionGroups as [kind, options], index (kind)}
                  {#if index > 0}<DropdownMenu.Separator />{/if}
                  <DropdownMenu.Group>
                    <DropdownMenu.Label class="text-sm text-kumo-subtle"
                      >{optionGroupLabels[
                        kind as keyof typeof optionGroupLabels
                      ]}</DropdownMenu.Label
                    >
                    {#each options ?? [] as option (option.type)}
                      <DropdownMenu.RadioItem value={option.type}
                        >{bestEffortLabel(
                          option.type,
                        )}<DropdownMenu.RadioItemIndicator
                        /></DropdownMenu.RadioItem
                      >
                    {/each}
                  </DropdownMenu.Group>
                {/each}
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu>
        </div>
      {/if}
    {/snippet}
  </PageHeader>

  {#if data.unavailable}
    <Banner
      variant="alert"
      icon={CloudOff}
      title={t("server_unavailable")}
      description={t("could_not_load_best_efforts")}
    />
  {:else if history && history.efforts.length > 0}
    <section class="grid gap-4">
      <h2 class="text-lg font-semibold">Your fastest {label} efforts</h2>
      <RecordPodium
        entries={podium.map((effort, index) => ({
          key: effort.activityId,
          rank: index + 1,
          title: medalNames[index],
          value: bestEffortValue(
            effort.value,
            history.valueKind,
            data.unitSystem,
          ),
          name: activityName({
            name: effort.activityName,
            sport: effort.sport,
          }),
          date: new Date(effort.startedAt).toLocaleDateString(),
          href: `/activities/${effort.activityId}`,
        }))}
      />
    </section>

    <section class="mt-10 grid gap-3">
      <div
        class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
      >
        <h2 class="text-lg font-semibold">{label} {t("performance")}</h2>
        <span class="text-base text-kumo-subtle"
          >{history.higherIsBetter
            ? t("higher_is_better")
            : t("higher_is_faster")}</span
        >
      </div>
      <BestEffortChart
        efforts={chartEfforts}
        {label}
        higherIsBetter={history.higherIsBetter}
        durations={history.valueKind === "duration"}
        tickScale={bestEffortTickScale(history.valueKind, data.unitSystem)}
        formatValue={(value) =>
          bestEffortValue(value, history.valueKind, data.unitSystem)}
        formatTick={(value) =>
          bestEffortTick(value, history.valueKind, data.unitSystem)}
        history={historyList}
        onrowneeded={showRow}
      />

      <h2 class="mt-7 text-lg font-semibold">{t("effort_history")}</h2>
      <div
        bind:this={historyList}
        data-sveltekit-preload-code="hover"
        data-sveltekit-preload-data={activityListPreload()}
      >
        <LayerCard class="divide-y divide-kumo-hairline">
          {#each recentEfforts as effort (effort.activityId)}
            <a
              data-chart-key={effort.activityId}
              class="group grid grid-cols-[2.5rem_minmax(0,1fr)_auto_1.25rem] items-center gap-x-3 px-4 py-3 hover:bg-kumo-tint sm:grid-cols-[2.5rem_minmax(0,1fr)_auto_auto_1.25rem]"
              href={`/activities/${effort.activityId}`}
            >
              <span
                class={[
                  "text-base font-semibold tabular-nums",
                  effort.overallRank <= 3
                    ? effort.overallRank === 1
                      ? "text-medal-gold"
                      : effort.overallRank === 2
                        ? "text-medal-silver"
                        : "text-medal-bronze"
                    : "text-kumo-inactive",
                ]}
                >{effort.overallRank <= 3
                  ? `#${effort.overallRank}`
                  : "—"}</span
              >
              <span class="grid min-w-0 gap-0.5">
                <strong class="text-base font-medium"
                  >{dates.format(new Date(effort.startedAt))}</strong
                >
                <span class="truncate text-base text-kumo-subtle"
                  >{activityName({
                    name: effort.activityName,
                    sport: effort.sport,
                  })}</span
                >
              </span>
              <span class="flex gap-1.5 max-sm:hidden">
                {#if effort.overallRank <= 3}<MedalChip
                    rank={effort.overallRank}
                    label={t("all_time")}
                  />{/if}
                {#if effort.yearRank <= 3}<MedalChip
                    rank={effort.yearRank}
                    label={String(effort.year)}
                  />{/if}
              </span>
              <span class="grid justify-items-end gap-0.5 text-right">
                <strong class="text-lg font-semibold tabular-nums"
                  >{bestEffortValue(
                    effort.value,
                    history.valueKind,
                    data.unitSystem,
                  )}</strong
                >
                {#if secondaryValue(effort)}<span
                    class="text-base text-kumo-subtle tabular-nums"
                    >{secondaryValue(effort)}</span
                  >{/if}
              </span>
              <ChevronRight
                class="text-kumo-subtle group-hover:text-kumo-default"
                size={18}
              />
            </a>
          {/each}
        </LayerCard>
      </div>
      {#if moreEfforts}
        <div class="grid justify-items-center" bind:this={listEnd}>
          <Button variant="secondary" onclick={showMore}
            >{t("load_more")}</Button
          >
        </div>
      {/if}
    </section>
  {:else if history}
    <LayerCard>
      <Empty
        title={t("no_efforts_yet", { effort: label })}
        description={t("import_more_activities", { activities: activityNoun })}
      >
        {#snippet icon()}<Award size={28} strokeWidth={1.5} />{/snippet}
      </Empty>
    </LayerCard>
  {/if}
</div>
