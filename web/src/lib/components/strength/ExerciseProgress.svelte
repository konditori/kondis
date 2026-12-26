<script lang="ts">
  import type { ExerciseDetailDtoOutput } from "@kondis/sdk";
  import { ChevronRight, Medal, TrendingUp, Trophy } from "@lucide/svelte";
  import { tick } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { Button } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Tabs } from "kumo-svelte/components/tabs";
  import { activityListPreload } from "#lib/activity-list-preload.ts";
  import BestEffortChart from "#lib/components/BestEffortChart.svelte";
  import BarbellDrawing from "#lib/components/strength/BarbellDrawing.svelte";
  import { dateTimeFormat } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    appWeightUnit,
    formatClock,
    formatKg,
    formatRpe,
    formatStrengthEstimate,
    formatStrengthWeight,
    KG_PER_LB,
    loadPlates,
    type PlateStock,
  } from "#lib/strength.ts";
  import type { UnitSystem } from "#lib/units.ts";

  let {
    detail,
    unitSystem,
    bar,
  }: {
    detail: ExerciseDetailDtoOutput;
    unitSystem: UnitSystem;
    bar: { barKg: number; collarKg: number; plates: PlateStock[] } | null;
  } = $props();

  type Session = ExerciseDetailDtoOutput["sessions"][number];
  type SessionSet = Session["sets"][number];
  type RecordKind = Session["records"][number];

  const pageSize = 20;
  let shown = $state(pageSize);

  /* A bodyweight lift only records the added load, so an estimated max of it means nothing. */
  const added = $derived(detail.exercise.measure === "bodyweight_reps");
  const weight = (kg: number) =>
    `${added ? "+" : ""}${formatStrengthWeight(kg, unitSystem)}`;
  const setText = (kg: number, reps: number) =>
    t("strength_weight_times_reps", { weight: weight(kg), reps });

  const series = $derived(
    detail.e1rmSeries.toSorted(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
    ),
  );
  const e1rmByWorkout = $derived(
    new Map(series.map((point) => [point.workoutId, point])),
  );
  const latest = $derived(series.at(-1) ?? null);

  /* The chart shows either the heaviest weight actually lifted in each session, at any rep count, or the
     estimated max. A bodyweight lift has no estimated max, so it only gets the weight. */
  let chartMeasure = $state<"e1rm" | "weight">("weight");
  const measure = $derived(added ? "weight" : chartMeasure);
  const weightSeries = $derived(
    detail.sessions
      .flatMap((session) => {
        const weights = session.sets.flatMap((set) =>
          set.kind === "working" &&
          !set.failed &&
          set.weightKg !== null &&
          set.weightKg > 0 &&
          set.reps !== null &&
          set.reps > 0
            ? [set.weightKg]
            : [],
        );
        return weights.length
          ? [
              {
                workoutId: session.workoutId,
                activityId: session.activityId,
                startedAt: session.startedAt,
                value: Math.max(...weights),
              },
            ]
          : [];
      })
      .toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)),
  );

  /* Rank sessions all time and within their year, so the chart marks the best ones like the running and
     riding charts do. An earlier session wins a tie. */
  function ranked(
    points: {
      workoutId: string;
      activityId: string | null;
      startedAt: string;
      value: number;
    }[],
  ) {
    const order = points
      .map((point, index) => ({ point, index }))
      .toSorted((a, b) => b.point.value - a.point.value || a.index - b.index);
    const overall = new Map(order.map(({ index }, rank) => [index, rank + 1]));
    const yearCounts = new Map<number, number>();
    const yearRank = new Map<number, number>();
    for (const { point, index } of order) {
      const year = new Date(point.startedAt).getFullYear();
      const rank = (yearCounts.get(year) ?? 0) + 1;
      yearCounts.set(year, rank);
      yearRank.set(index, rank);
    }
    return points.map((point, index) => ({
      key: point.workoutId,
      startedAt: point.startedAt,
      value: point.value,
      overallRank: overall.get(index)!,
      yearRank: yearRank.get(index)!,
      href: workoutHref(point),
      name: workoutNames.get(point.workoutId) ?? "",
    }));
  }

  const chartPoints = $derived(
    ranked(
      measure === "weight"
        ? weightSeries
        : series.map((point) => ({
            workoutId: point.workoutId,
            activityId: point.activityId,
            startedAt: point.startedAt,
            value: point.e1rm,
          })),
    ),
  );
  const chartTitle = $derived(
    measure === "weight"
      ? t("strength_heaviest_per_workout")
      : t("strength_e1rm_label"),
  );

  const heaviestPlates = $derived(
    detail.heaviest && detail.exercise.equipment === "barbell" && bar
      ? loadPlates(
          detail.heaviest.weightKg,
          bar.barKg,
          bar.plates,
          bar.collarKg,
        )
      : null,
  );

  const sessions = $derived(detail.sessions.slice(0, shown));
  const workoutNames = $derived(
    new Map(
      detail.sessions.map(({ workoutId, workoutName }) => [
        workoutId,
        workoutName,
      ]),
    ),
  );

  /* The history the chart pins over and keeps in step with. When the chart is dragged back past the
     sessions shown, more of them are shown to follow it. */
  let historyList = $state<HTMLElement | null>(null);
  function showRow(workoutId: string) {
    const index = detail.sessions.findIndex(
      (session) => session.workoutId === workoutId,
    );
    if (index >= shown) shown = Math.ceil((index + 1) / pageSize) * pageSize;
  }

  /* A workout's medal links to its row here, as #activity-<id>: show enough of the history to reach it,
     bring it to the middle of the screen and mark it. Going back keeps the scroll the browser restored. */
  const targetActivity = $derived(
    page.url.hash.startsWith("#activity-")
      ? decodeURIComponent(page.url.hash.slice("#activity-".length))
      : null,
  );
  afterNavigate(async ({ type }) => {
    if (!targetActivity || type === "popstate") return;
    const index = detail.sessions.findIndex(
      ({ activityId }) => activityId === targetActivity,
    );
    if (index < 0) return;
    shown = Math.max(shown, Math.ceil((index + 1) / pageSize) * pageSize);
    await tick();
    const row = document.getElementById(`activity-${targetActivity}`);
    if (!row) return;
    /* In the middle of what the pinned chart leaves of the screen. */
    const chart = historyList
      ?.closest("section")
      ?.querySelector<HTMLElement>("[data-testid=progress-chart]");
    const pinned =
      chart && getComputedStyle(chart).position === "sticky"
        ? Number.parseFloat(getComputedStyle(chart).top) + chart.offsetHeight
        : 0;
    const box = row.getBoundingClientRect();
    scrollBy({
      top: box.top - (pinned + (innerHeight - pinned - box.height) / 2),
      behavior: "instant",
    });
  });

  function workoutHref(lift: { activityId: string | null; workoutId: string }) {
    return lift.activityId
      ? `/activities/${lift.activityId}`
      : `/train/live/${lift.workoutId}`;
  }

  function longDate(value: string) {
    return dateTimeFormat({
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date(value));
  }

  function sessionDate(value: string) {
    return dateTimeFormat({
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date(value));
  }

  function setLabel(set: SessionSet) {
    const parts: string[] = [];
    if (set.weightKg !== null) {
      parts.push(
        set.reps === null
          ? weight(set.weightKg)
          : setText(set.weightKg, set.reps),
      );
    } else if (set.reps !== null) {
      parts.push(t("strength_reps_value", { reps: set.reps }));
    }
    if (set.distanceM !== null)
      parts.push(`${formatKg(set.distanceM)} ${t("strength_unit_m")}`);
    if (set.durationSeconds !== null)
      parts.push(formatClock(set.durationSeconds));
    if (set.rir !== null)
      parts.push(t("strength_rir_value", { value: set.rir }));
    else if (set.rpe !== null)
      parts.push(t("strength_rpe_value", { value: formatRpe(set.rpe) }));
    return parts.join(" ");
  }

  /* Runs of identical sets read as one line, "75 kg × 5 · 3 sets". Warm-ups only show as a count. */
  function setGroups(sets: SessionSet[]) {
    const groups: { label: string; count: number; failed: boolean }[] = [];
    for (const set of sets) {
      if (set.kind === "warmup") continue;
      const label = setLabel(set);
      const last = groups.at(-1);
      if (last && last.label === label && last.failed === set.failed)
        last.count += 1;
      else groups.push({ label, count: 1, failed: set.failed });
    }
    return groups;
  }

  const recordLabels: Record<RecordKind, string> = {
    heaviest: t("strength_record_kind_heaviest"),
    e1rm: t("strength_record_kind_e1rm"),
    reps_at_weight: t("strength_record_kind_reps"),
  };
</script>

{#if detail.heaviest}
  <section class="grid gap-4">
    <h2 class="text-lg font-semibold">{t("strength_records_heading")}</h2>
    <div class="grid gap-3 sm:grid-cols-3">
      <LayerCard
        as="a"
        href={workoutHref(detail.heaviest)}
        class="group relative grid content-start gap-3 px-5 pt-4 pb-5 hover:ring-kumo-interact sm:ring-2 sm:ring-(--medal-gold)"
      >
        <span
          class="flex items-center gap-1.5 text-base font-semibold text-medal-gold"
          ><Trophy size={18} />{t("strength_heaviest_lift")}</span
        >
        <span class="flex items-end justify-between gap-3">
          <strong
            class="text-4xl leading-none font-semibold whitespace-nowrap tabular-nums text-kumo-default"
            >{weight(detail.heaviest.weightKg)}<span
              class="ml-1.5 text-xl font-medium text-kumo-subtle"
              >× {detail.heaviest.reps}</span
            ></strong
          >
          {#if heaviestPlates}
            <span class="flex w-14 shrink-0" aria-hidden="true">
              <BarbellDrawing
                load={heaviestPlates}
                barKg={bar?.barKg}
                height={40}
                compact
              />
            </span>
          {/if}
        </span>
        <span class="text-base text-kumo-subtle"
          >{longDate(detail.heaviest.achievedAt)}</span
        >
        <ChevronRight
          class="absolute top-4 right-4 text-kumo-subtle group-hover:text-kumo-default"
          size={18}
        />
      </LayerCard>

      {#if detail.bestE1rm && !added}
        <LayerCard
          as="a"
          href={workoutHref(detail.bestE1rm)}
          class="group relative grid content-start gap-3 px-5 pt-4 pb-5 hover:ring-kumo-interact"
        >
          <span
            class="flex items-center gap-1.5 text-base font-semibold text-kumo-subtle"
            ><Medal size={18} />{t("strength_best_e1rm")}</span
          >
          <strong
            class="text-4xl leading-none font-semibold tabular-nums text-kumo-default"
            >{formatStrengthEstimate(detail.bestE1rm.e1rm, unitSystem)}</strong
          >
          <span class="grid gap-0.5 text-base text-kumo-subtle">
            <span class="tabular-nums"
              >{t("strength_from_set", {
                set: setText(detail.bestE1rm.weightKg, detail.bestE1rm.reps),
              })}</span
            >
            <span>{longDate(detail.bestE1rm.achievedAt)}</span>
          </span>
          <ChevronRight
            class="absolute top-4 right-4 text-kumo-subtle group-hover:text-kumo-default"
            size={18}
          />
        </LayerCard>
      {/if}

      {#if latest && detail.bestE1rm && !added}
        <LayerCard
          as="a"
          href={workoutHref(latest)}
          class="group relative grid content-start gap-3 px-5 pt-4 pb-5 hover:ring-kumo-interact"
        >
          <span
            class="flex items-center gap-1.5 text-base font-semibold text-kumo-subtle"
            ><TrendingUp size={18} />{t("strength_latest_e1rm")}</span
          >
          <strong
            class="text-4xl leading-none font-semibold tabular-nums text-kumo-default"
            >{formatStrengthEstimate(latest.e1rm, unitSystem)}</strong
          >
          <span class="grid gap-0.5 text-base text-kumo-subtle">
            <span class="tabular-nums"
              >{t("strength_percent_of_best", {
                percent: Math.round((latest.e1rm / detail.bestE1rm.e1rm) * 100),
              })}</span
            >
            <span>{longDate(latest.startedAt)}</span>
          </span>
          <ChevronRight
            class="absolute top-4 right-4 text-kumo-subtle group-hover:text-kumo-default"
            size={18}
          />
        </LayerCard>
      {/if}
    </div>
  </section>
{/if}

{#if detail.repMaxes.length}
  <section class="mt-10 grid gap-3">
    <div class="grid gap-1">
      <h2 class="text-lg font-semibold">{t("strength_rep_maxes")}</h2>
      <p class="text-sm text-kumo-subtle">{t("strength_rep_maxes_note")}</p>
    </div>
    <LayerCard class="divide-y divide-kumo-hairline">
      {#each detail.repMaxes as best (best.reps)}
        <a
          class="group grid grid-cols-[3.5rem_minmax(0,1fr)_auto_1.25rem] items-center gap-x-3 px-4 py-3 hover:bg-kumo-tint"
          href={workoutHref(best)}
        >
          <span class="text-base font-semibold tabular-nums text-kumo-subtle"
            >{t("strength_rep_max", { reps: best.reps })}</span
          >
          <strong class="text-lg font-semibold tabular-nums"
            >{weight(best.weightKg)}</strong
          >
          <time
            class="text-right text-base text-kumo-subtle"
            datetime={best.achievedAt}>{longDate(best.achievedAt)}</time
          >
          <ChevronRight
            class="text-kumo-subtle group-hover:text-kumo-default"
            size={18}
          />
        </a>
      {/each}
    </LayerCard>
  </section>
{/if}

<section class="mt-10 grid gap-3">
  {#if chartPoints.length > 1}
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h2 class="text-lg font-semibold">{chartTitle}</h2>
      {#if !added}
        <Tabs
          aria-label={t("strength_chart_measure")}
          value={chartMeasure}
          onValueChange={(value: string) =>
            (chartMeasure = value as "e1rm" | "weight")}
          items={[
            { value: "weight", label: t("strength_weight") },
            { value: "e1rm", label: t("strength_e1rm_short") },
          ]}
        />
      {/if}
    </div>
    <BestEffortChart
      efforts={chartPoints}
      label={chartTitle}
      higherIsBetter
      tickScale={appWeightUnit(unitSystem) === "lb" ? KG_PER_LB : 1}
      formatValue={(kg) =>
        measure === "weight"
          ? weight(kg)
          : formatStrengthEstimate(kg, unitSystem)}
      formatTick={(kg) =>
        `${added ? "+" : ""}${formatStrengthWeight(kg, unitSystem)}`}
      history={historyList}
      onrowneeded={showRow}
    />
    <h2 class="mt-7 text-lg font-semibold">{t("strength_history")}</h2>
  {:else}
    <h2 class="text-lg font-semibold">{t("strength_history")}</h2>
  {/if}
  {#if sessions.length}
    <div
      bind:this={historyList}
      data-sveltekit-preload-code="hover"
      data-sveltekit-preload-data={activityListPreload()}
    >
      <LayerCard class="divide-y divide-kumo-hairline">
        {#each sessions as session (session.workoutId)}
          {@const estimate = e1rmByWorkout.get(session.workoutId)}
          {@const warmups = session.sets.filter(
            (set) => set.kind === "warmup",
          ).length}
          {@const target =
            session.activityId !== null &&
            session.activityId === targetActivity}
          <a
            id={session.activityId
              ? `activity-${session.activityId}`
              : undefined}
            data-chart-key={session.workoutId}
            class={[
              "group grid grid-cols-[minmax(0,1fr)_auto_1.25rem] items-center gap-x-3 px-4 py-3 hover:bg-kumo-tint",
              target && "target",
            ]}
            aria-current={target ? "true" : undefined}
            href={workoutHref(session)}
          >
            <span class="grid min-w-0 gap-1">
              <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <strong class="text-base font-medium"
                  >{sessionDate(session.startedAt)}</strong
                >
                <span class="truncate text-base text-kumo-subtle"
                  >{session.workoutName}</span
                >
                {#each session.records as kind (kind)}
                  <span
                    class="inline-flex items-center gap-1 rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium text-medal-gold"
                    ><Medal size={13} /> {recordLabels[kind]}</span
                  >
                {/each}
              </span>
              <span
                class="flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-kumo-subtle tabular-nums"
              >
                {#each setGroups(session.sets) as group}
                  <span class={group.failed ? "line-through" : ""}
                    ><span class="font-medium text-kumo-default"
                      >{group.label}</span
                    >{#if group.count > 1}
                      · {t("strength_sets_count", {
                        count: group.count,
                      })}{/if}</span
                  >
                {/each}
                {#if warmups}
                  <span>{t("strength_warmups_count", { count: warmups })}</span>
                {/if}
              </span>
            </span>
            {#if estimate && !added}
              <span class="grid justify-items-end gap-0.5 text-right">
                <strong class="text-lg font-semibold tabular-nums"
                  >{formatStrengthEstimate(estimate.e1rm, unitSystem)}</strong
                >
                <span class="text-sm text-kumo-subtle"
                  >{t("strength_e1rm_short")}</span
                >
              </span>
            {:else}
              <span></span>
            {/if}
            <ChevronRight
              class="text-kumo-subtle group-hover:text-kumo-default"
              size={18}
            />
          </a>
        {/each}
      </LayerCard>
    </div>
    {#if detail.sessions.length > shown}
      <Button
        variant="ghost"
        class="justify-self-center text-kumo-link"
        onclick={() => (shown += pageSize)}>{t("show_more")}</Button
      >
    {/if}
  {:else}
    <p class="text-sm text-kumo-subtle">{t("strength_history_empty")}</p>
  {/if}
</section>

<style>
  /* The row a medal linked to lights up once as it arrives, then keeps a tint of its own, apart from the
     hover tint and the record chips, so it stays easy to find again. */
  .target {
    --target-tint: color-mix(
      in srgb,
      var(--border-strong) 24%,
      var(--surface-muted)
    );
    background-color: var(--target-tint);
    animation: target-arrive 1.6s ease-out 0.2s backwards;
  }

  .target:hover {
    background-color: color-mix(
      in srgb,
      var(--border-strong) 34%,
      var(--surface-muted)
    );
  }

  @keyframes target-arrive {
    from {
      background-color: color-mix(
        in srgb,
        var(--border-strong) 60%,
        var(--surface-muted)
      );
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .target {
      animation: none;
    }
  }
</style>
