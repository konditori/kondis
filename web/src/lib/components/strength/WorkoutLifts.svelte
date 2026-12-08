<script lang="ts">
  import { Medal, Trophy } from "@lucide/svelte";
  import { ordinal, splitUnit } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    formatStrengthWeight,
    loadPlates,
    plateColour,
    plateShape,
  } from "#lib/strength.ts";
  import type { Activity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";

  type Summary = NonNullable<Activity["strength"]>;
  type Lift = Summary["exercises"][number];
  type LiftSet = Lift["sets"][number];

  /* Each lift in a finished workout, laid out on the same grid as the stats above it. Sets at one weight
     share a drawing: a barbell set is the loaded end of the bar, so the plates show the weight the way it
     looked in the gym, a dumbbell set is a dumbbell, and anything else is a column as tall as its share of
     the lift's heaviest set. */
  let {
    summary,
    unitSystem,
    limit = 6,
  }: {
    summary: Summary;
    unitSystem: UnitSystem;
    limit?: number;
  } = $props();

  // Full competition sets of plates, so any weight a gym can load draws the way it was loaded.
  const PLATES = [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5, 0.25].map(
    (weightKg) => ({ weightKg, count: 20 }),
  );

  const GLYPH_HEIGHT = 58;
  const VIEW_HEIGHT = 470;
  const MID = VIEW_HEIGHT / 2;
  const COLLAR = { width: 30, height: 110 };
  const SLEEVE = 50;
  const GAP = 6;
  // Plates drawn twice as thick as they are, or a 1.25 kg plate is a hairline at this size.
  const THICKNESS = 2;

  type Glyph =
    | {
        kind: "plates";
        width: number;
        plates: {
          x: number;
          width: number;
          height: number;
          weightKg: number;
        }[];
      }
    | { kind: "dumbbell" }
    | { kind: "column"; share: number }
    | { kind: "bodyweight" };

  function glyph(weightKg: number, lift: Lift, heaviestKg: number): Glyph {
    if (weightKg <= 0) return { kind: "bodyweight" };
    if (lift.equipment === "dumbbell") return { kind: "dumbbell" };
    if (lift.barKg !== null && weightKg >= lift.barKg) {
      const load = loadPlates(weightKg, lift.barKg, PLATES);
      if (load.shortKg < 0.001) {
        let x = COLLAR.width + GAP;
        const plates = load.perSide.flatMap((plate) =>
          Array.from({ length: plate.count }, () => {
            const shape = plateShape(plate.weightKg);
            const item = {
              x,
              width: shape.width * THICKNESS,
              height: shape.height,
              weightKg: plate.weightKg,
            };
            x += item.width + GAP;
            return item;
          }),
        );
        // An empty bar still shows a stub of sleeve, so it reads as a bar.
        return { kind: "plates", width: Math.max(x + 40, 140), plates };
      }
    }
    return {
      kind: "column",
      share: heaviestKg > 0 ? Math.max(0.18, weightKg / heaviestKg) : 1,
    };
  }

  /* Neighbouring sets at the same weight, so 3 × 5 at 75 kg is one drawing rather than three. */
  function groups(sets: readonly LiftSet[]) {
    const result: { weightKg: number; reps: number[] }[] = [];
    for (const set of sets) {
      const weightKg = set.weightKg ?? 0;
      const last = result.at(-1);
      if (
        last &&
        Math.round(last.weightKg * 1000) === Math.round(weightKg * 1000)
      )
        last.reps.push(set.reps);
      else result.push({ weightKg, reps: [set.reps] });
    }
    return result;
  }

  function repsCaption(reps: readonly number[]): string {
    if (reps.length > 1 && reps.every((count) => count === reps[0]))
      return `${reps.length}×${reps[0]}`;
    return reps.join(", ");
  }

  function groupLabel(group: { weightKg: number; reps: number[] }): string {
    const sets = repsCaption(group.reps);
    return group.weightKg > 0
      ? `${formatStrengthWeight(group.weightKg, unitSystem)}: ${sets}`
      : `${sets} ${t("strength_reps_unit")}`;
  }

  const recordLifts = $derived(
    new Set(summary.records.map(({ exerciseId }) => exerciseId)),
  );

  const tiles = $derived(
    summary.exercises.slice(0, limit).map((lift) => {
      const heaviestKg = Math.max(
        0,
        ...lift.sets.map((set) => set.weightKg ?? 0),
      );
      const mostReps = Math.max(0, ...lift.sets.map((set) => set.reps));
      return {
        lift,
        value:
          heaviestKg > 0
            ? splitUnit(formatStrengthWeight(heaviestKg, unitSystem))
            : { amount: String(mostReps), unit: t("strength_reps_unit") },
        groups: groups(lift.sets).map((group) => ({
          ...group,
          glyph: glyph(group.weightKg, lift, heaviestKg),
          caption: repsCaption(group.reps),
          label: groupLabel(group),
        })),
        badge: recordLifts.has(lift.exerciseId)
          ? ({ icon: "record", rank: 1, label: t("strength_record") } as const)
          : lift.yearRank
            ? ({
                icon: "medal",
                rank: lift.yearRank,
                label:
                  lift.yearRank === 1
                    ? t("strength_year_medal", { year: summary.year })
                    : t("strength_year_medal_ranked", {
                        rank: ordinal(lift.yearRank),
                        year: summary.year,
                      }),
              } as const)
            : null,
      };
    }),
  );
  const moreLifts = $derived(Math.max(0, summary.exercises.length - limit));
</script>

<div class="grid gap-3">
  <ul
    class="workout-lifts -mb-4 grid grid-cols-3 gap-y-1"
    style:--glyph-height="{GLYPH_HEIGHT}px"
    aria-label={t("strength_workout_lifts")}
  >
    {#each tiles as tile (tile.lift.exerciseId)}
      <li
        class="lift row-span-3 grid min-w-0 grid-rows-subgrid border-kumo-hairline"
      >
        <span
          class="line-clamp-2 text-base leading-snug break-words text-kumo-subtle"
          >{tile.lift.exerciseName}</span
        >
        <strong
          class="flex items-baseline gap-1 text-xl leading-7 font-semibold whitespace-nowrap tabular-nums text-kumo-default"
          >{tile.value.amount}{#if tile.value.unit}<span
              class="text-sm font-medium text-kumo-subtle"
              >{tile.value.unit}</span
            >{/if}
          {#if tile.badge}
            <span
              class={[
                "ml-1 inline-grid shrink-0 place-items-center self-center",
                tile.badge.rank === 1
                  ? "text-medal-gold"
                  : tile.badge.rank === 2
                    ? "text-medal-silver"
                    : "text-medal-bronze",
              ]}
              role="img"
              title={tile.badge.label}
              aria-label={tile.badge.label}
            >
              {#if tile.badge.icon === "record"}
                <Trophy
                  size={16}
                  strokeWidth={2}
                  class="fill-[color-mix(in_oklch,currentColor_35%,transparent)]"
                />
              {:else}
                <Medal size={16} strokeWidth={2} />
              {/if}
            </span>
          {/if}</strong
        >
        <ol class="mt-1 mb-4 flex flex-wrap items-end gap-x-3 gap-y-2">
          {#each tile.groups as group, index (index)}
            <li
              class="grid justify-items-start gap-1"
              title={group.label}
              aria-label={group.label}
            >
              {#if group.glyph.kind === "plates"}
                <svg
                  class="set-glyph"
                  viewBox="0 0 {group.glyph.width} {VIEW_HEIGHT}"
                  style:width="{(GLYPH_HEIGHT * group.glyph.width) /
                    VIEW_HEIGHT}px"
                  aria-hidden="true"
                >
                  <rect
                    x="0"
                    y={MID - SLEEVE / 2}
                    width={group.glyph.width}
                    height={SLEEVE}
                    rx="8"
                    class="steel"
                  />
                  <rect
                    x="0"
                    y={MID - COLLAR.height / 2}
                    width={COLLAR.width}
                    height={COLLAR.height}
                    rx="8"
                    class="steel-dark"
                  />
                  {#each group.glyph.plates as plate, plateIndex (plateIndex)}
                    {@const colour = plateColour(plate.weightKg)}
                    <rect
                      x={plate.x}
                      y={MID - plate.height / 2}
                      width={plate.width}
                      height={plate.height}
                      rx="10"
                      fill={colour.fill}
                      stroke={colour.edge}
                      stroke-width="10"
                      class:plate-black={plate.weightKg >= 2.5 &&
                        plate.weightKg < 5}
                    />
                  {/each}
                </svg>
              {:else if group.glyph.kind === "dumbbell"}
                <svg
                  class="set-glyph"
                  viewBox="0 0 520 {VIEW_HEIGHT}"
                  style:width="{(GLYPH_HEIGHT * 520) / VIEW_HEIGHT}px"
                  aria-hidden="true"
                >
                  <rect
                    x="120"
                    y={MID - 28}
                    width="280"
                    height="56"
                    rx="14"
                    class="steel"
                  />
                  <rect
                    x="40"
                    y={MID - 120}
                    width="100"
                    height="240"
                    rx="30"
                    class="iron"
                  />
                  <rect
                    x="380"
                    y={MID - 120}
                    width="100"
                    height="240"
                    rx="30"
                    class="iron"
                  />
                </svg>
              {:else if group.glyph.kind === "column"}
                <svg
                  class="set-glyph"
                  viewBox="0 0 150 {VIEW_HEIGHT}"
                  style:width="{(GLYPH_HEIGHT * 150) / VIEW_HEIGHT}px"
                  aria-hidden="true"
                >
                  <rect
                    x="15"
                    y={VIEW_HEIGHT - 450 * group.glyph.share - 10}
                    width="120"
                    height={450 * group.glyph.share}
                    rx="24"
                    class="iron"
                  />
                </svg>
              {/if}
              <span class="text-sm leading-none text-kumo-subtle tabular-nums"
                >{group.caption}</span
              >
            </li>
          {/each}
        </ol>
      </li>
    {/each}
  </ul>
  {#if moreLifts > 0}
    <p class="text-sm text-kumo-subtle">
      {t("strength_achievement_more", { count: moreLifts })}
    </p>
  {/if}
</div>

<style>
  /* Lifts sit in the stats' columns, with the same hairline between them and none at the start of a row. */
  .lift {
    padding-inline: 1rem;
    border-left-width: 1px;
  }
  .lift:nth-child(3n + 1) {
    padding-left: 0;
    border-left-width: 0;
  }
  .set-glyph {
    display: block;
    height: var(--glyph-height);
  }
  .steel {
    fill: #a6abb2;
  }
  .steel-dark {
    fill: #6c7178;
  }
  .iron {
    fill: #4a4e55;
  }
  /* The black change plate would vanish into a dark card without a lighter rim. */
  :global([data-theme="dark"]) .plate-black {
    stroke: #8a8f96;
  }
  :global([data-theme="dark"]) .iron {
    fill: #8a8f96;
  }
</style>
