<script lang="ts">
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { localDate } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { formatClock, formatStrengthWeight } from "#lib/strength.ts";

  let { data } = $props();
  const series = $derived(
    data.detail.e1rmSeries.toSorted(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
    ),
  );
  const range = $derived.by(() => {
    const weights = series.map(({ e1rm }) => e1rm);
    return {
      low: Math.min(...weights),
      high: Math.max(...weights),
      first: Date.parse(series[0]?.startedAt ?? ""),
      last: Date.parse(series.at(-1)?.startedAt ?? ""),
    };
  });
  const plot = $derived(
    series.map(({ startedAt, e1rm }) => ({
      x:
        range.last === range.first
          ? 300
          : 16 +
            ((Date.parse(startedAt) - range.first) /
              (range.last - range.first)) *
              568,
      y:
        range.high === range.low
          ? 96
          : 170 - ((e1rm - range.low) / (range.high - range.low)) * 148,
      date: startedAt,
      value: e1rm,
    })),
  );

  function setLabel(set: {
    weightKg: number | null;
    reps: number | null;
    durationSeconds: number | null;
  }) {
    const parts: string[] = [];
    if (set.weightKg !== null) {
      parts.push(formatStrengthWeight(set.weightKg, data.unitSystem));
      if (set.reps !== null) parts.push(`× ${set.reps}`);
    } else if (set.reps !== null) {
      parts.push(`${set.reps} ${t("strength_reps_unit")}`);
    }
    if (set.durationSeconds !== null)
      parts.push(formatClock(set.durationSeconds));
    return parts.join(" ");
  }
</script>

<svelte:head><title>{data.detail.exercise.name} · Kondis</title></svelte:head>
<main class="mx-auto grid w-full max-w-2xl gap-5 px-4 py-8">
  <a class="text-sm text-kumo-link" href="/train/exercises"
    >‹ {t("strength_exercises")}</a
  >
  <PageHeader title={data.detail.exercise.name} />
  {#if series.length}
    <section class="rounded-lg border border-kumo-hairline p-4">
      <h2 class="text-lg font-semibold">{t("strength_e1rm_label")}</h2>
      <p class="text-3xl font-semibold tabular-nums">
        {formatStrengthWeight(series.at(-1)!.e1rm, data.unitSystem)}
      </p>
      <svg
        viewBox="0 0 600 184"
        class="mt-2 w-full text-signal-text"
        role="img"
        aria-label={t("strength_e1rm_label")}
      >
        <path
          d="M16 22H584 M16 96H584 M16 170H584"
          class="stroke-kumo-hairline"
        />
        <polyline
          points={plot.map(({ x, y }) => `${x},${y}`).join(" ")}
          fill="none"
          stroke="currentColor"
          stroke-width="3"
        />
        {#each plot as point}
          <circle cx={point.x} cy={point.y} r="4" fill="currentColor"
            ><title
              >{localDate(point.date)} · {formatStrengthWeight(
                point.value,
                data.unitSystem,
              )}</title
            ></circle
          >
        {/each}
      </svg>
      <div class="flex justify-between gap-3 text-sm text-kumo-subtle">
        <span>{localDate(series[0].startedAt)}</span><span
          >{localDate(series.at(-1)!.startedAt)}</span
        >
      </div>
    </section>
  {/if}

  <section>
    <h2 class="mb-2 text-lg font-semibold">{t("strength_record")}</h2>
    {#if data.detail.bests.repsByWeight.length}
      <table class="w-full text-left tabular-nums">
        <thead class="text-sm text-kumo-subtle"
          ><tr
            ><th class="py-2 font-medium">{t("strength_weight")}</th><th
              class="py-2 font-medium">{t("strength_reps")}</th
            ></tr
          ></thead
        >
        <tbody class="divide-y divide-kumo-hairline">
          {#each data.detail.bests.repsByWeight.toReversed() as best (best.weightKg)}
            <tr
              ><td class="py-2"
                >{formatStrengthWeight(best.weightKg, data.unitSystem)}</td
              ><td class="py-2">{best.reps}</td></tr
            >
          {/each}
        </tbody>
      </table>
    {:else}
      <p class="text-sm text-kumo-subtle">{t("strength_no_logged_sets")}</p>
    {/if}
  </section>
  <section>
    <h2 class="mb-2 text-lg font-semibold">{t("strength_history")}</h2>
    <ul class="divide-y divide-kumo-hairline">
      {#each data.detail.sessions as session (session.workoutId)}
        <li class="grid gap-1 py-3">
          <a
            class="font-medium text-kumo-link"
            href={`/train/live/${session.workoutId}`}
            >{localDate(session.startedAt)}</a
          >
          <div
            class="flex flex-wrap gap-x-3 gap-y-1 text-sm text-kumo-subtle tabular-nums"
          >
            {#each session.sets as set}
              <span>{setLabel(set)}</span>
            {/each}
          </div>
        </li>
      {:else}
        <li class="text-sm text-kumo-subtle">{t("strength_history_empty")}</li>
      {/each}
    </ul>
  </section>
</main>
