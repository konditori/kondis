<script lang="ts">
  import {
    Award,
    CalendarCheck,
    ChevronRight,
    CloudOff,
    Medal,
    Timer,
    Trophy,
  } from "@lucide/svelte";
  import { goto, refreshAll } from "$app/navigation";
  import { bestEffortLabel } from "#lib/best-efforts.ts";
  import { Banner } from "kumo-svelte/components/banner";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import BestEffortChart from "#lib/components/BestEffortChart.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import {
    activityName,
    bestEffortValue,
    duration,
    pace,
  } from "#lib/format.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  $effect(() => {
    if (!data.eventsUrl) return;
    return subscribeToActivityEvents(
      data.eventsUrl,
      (event) => {
        if (event.type === "activity.best-efforts.available") void refreshAll();
      },
      () => {},
    );
  });
  const history = $derived(data.history);
  const label = $derived(history ? bestEffortLabel(history.type) : "");
  const podium = $derived(
    history
      ? history.efforts
          .filter((effort) => effort.overallRank <= 3)
          .toSorted((a, b) => a.overallRank - b.overallRank)
      : [],
  );
  const recentEfforts = $derived(history ? [...history.efforts].reverse() : []);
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
      <nav
        class="inline-flex w-max rounded-lg bg-kumo-fill p-0.5"
        aria-label={t("best_effort_sport")}
      >
        {#each [{ sport: "run", href: "/best-efforts/run/5k", label: t("run") }, { sport: "ride", href: "/best-efforts/ride/10k", label: t("ride") }] as tab (tab.sport)}
          <a
            class="rounded-md px-3 py-1 text-base font-medium text-kumo-subtle hover:text-kumo-default aria-[current=page]:bg-kumo-base aria-[current=page]:text-kumo-default aria-[current=page]:shadow-xs aria-[current=page]:ring aria-[current=page]:ring-kumo-line"
            href={tab.href}
            aria-current={history?.sport === tab.sport ? "page" : undefined}
            >{tab.label}</a
          >
        {/each}
      </nav>
    {/snippet}
    {#snippet actions()}
      {#if history}
        <label class="grid gap-1.5" for="effort-distance">
          <span class="text-base font-medium text-kumo-subtle"
            >{t("effort")}</span
          >
          <select
            id="effort-distance"
            class="h-9 min-w-40 rounded-lg bg-kumo-control px-3 text-base font-medium text-kumo-default shadow-xs ring ring-kumo-line outline-none focus:ring-2 focus:ring-kumo-focus"
            value={history.type}
            onchange={(event) => selectEffort(event.currentTarget.value)}
          >
            {#each optionGroups as [kind, options]}
              <optgroup
                label={optionGroupLabels[
                  kind as keyof typeof optionGroupLabels
                ]}
              >
                {#each options ?? [] as option}<option value={option.type}
                    >{bestEffortLabel(option.type)}</option
                  >{/each}
              </optgroup>
            {/each}
          </select>
        </label>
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
      <div class="grid gap-3 sm:grid-cols-3">
        {#each podium as effort, index}
          <LayerCard
            as="a"
            href={`/activities/${effort.activityId}`}
            class={`group relative grid gap-3 px-5 pt-4 pb-5 hover:ring-kumo-interact ${index === 0 ? "sm:ring-2 sm:ring-(--medal-gold)" : ""}`}
          >
            <span
              class="flex items-center gap-1.5 text-base font-semibold {index ===
              0
                ? 'text-medal-gold'
                : index === 1
                  ? 'text-medal-silver'
                  : 'text-medal-bronze'}"
              ><Medal size={18} />{medalNames[index]}</span
            >
            <strong
              class="text-4xl leading-none font-semibold tabular-nums text-kumo-default"
              >{bestEffortValue(
                effort.value,
                history.valueKind,
                data.unitSystem,
              )}</strong
            >
            <span class="grid gap-0.5">
              <span class="truncate text-base font-medium"
                >{activityName({
                  name: effort.activityName,
                  sport: effort.sport,
                })}</span
              >
              <span class="text-base text-kumo-subtle"
                >{new Date(effort.startedAt).toLocaleDateString()}</span
              >
            </span>
            <ChevronRight
              class="absolute top-4 right-4 text-kumo-subtle group-hover:text-kumo-default"
              size={18}
            />
          </LayerCard>
        {/each}
      </div>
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
      <LayerCard class="px-3 pt-4 pb-2 sm:px-5">
        <BestEffortChart
          efforts={history.efforts}
          {label}
          valueKind={history.valueKind}
          higherIsBetter={history.higherIsBetter}
          unitSystem={data.unitSystem}
        />
      </LayerCard>
    </section>

    <section class="mt-10 grid gap-3">
      <h2 class="text-lg font-semibold">{t("effort_history")}</h2>
      <LayerCard class="divide-y divide-kumo-hairline">
        {#each recentEfforts as effort}
          <a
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
              >{effort.overallRank <= 3 ? `#${effort.overallRank}` : "—"}</span
            >
            <span class="grid min-w-0 gap-0.5">
              <strong class="text-base font-medium"
                >{new Date(effort.startedAt).toLocaleDateString(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}</strong
              >
              <span class="truncate text-base text-kumo-subtle"
                >{activityName({
                  name: effort.activityName,
                  sport: effort.sport,
                })}</span
              >
            </span>
            <span class="flex gap-1.5 max-sm:hidden">
              {#if effort.overallRank <= 3}<span
                  class={[
                    "inline-flex items-center gap-1 rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium",
                    effort.overallRank === 1
                      ? "text-medal-gold"
                      : effort.overallRank === 2
                        ? "text-medal-silver"
                        : "text-medal-bronze",
                  ]}><Medal size={13} /> {t("all_time")}</span
                >{/if}
              {#if effort.yearRank <= 3}<span
                  class={[
                    "inline-flex items-center gap-1 rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium",
                    effort.yearRank === 1
                      ? "text-medal-gold"
                      : effort.yearRank === 2
                        ? "text-medal-silver"
                        : "text-medal-bronze",
                  ]}><Medal size={13} /> {effort.year}</span
                >{/if}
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
