<script lang="ts">
  import { strengthControllerGetLive } from "@kondis/sdk/effect";
  import { onMount } from "svelte";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import LiveDot from "#lib/components/LiveDot.svelte";
  import LivePill from "#lib/components/LivePill.svelte";
  import LoggedSets from "#lib/components/strength/LoggedSets.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { duration } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { elapsedSeconds } from "#lib/strength.ts";
  import { userDisplayName } from "#lib/user-name.ts";

  let { data } = $props();
  let now = $state(Date.now());
  let latest = $state<{ id: string; view: typeof data.workout }>();
  let unavailable = $state(false);
  let activityId = $state<string | null>(null);
  const workout = $derived(
    latest?.id === data.workoutId ? latest.view : data.workout,
  );
  const live = $derived(!unavailable && !activityId);
  const paused = $derived(workout.pausedAt !== null);
  const athleteName = $derived(userDisplayName(workout.athlete));

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1_000);
    return () => clearInterval(timer);
  });

  $effect(() => {
    const id = data.workoutId;
    let generation = 0;
    unavailable = false;
    activityId = null;
    async function refresh() {
      const request = ++generation;
      try {
        const view = await runRequest(
          strengthControllerGetLive({ id }, getSdkRequestOptions()),
        );
        if (request !== generation) return;
        latest = { id, view };
        activityId = view.activityId;
        unavailable = false;
      } catch (cause) {
        if (
          request === generation &&
          (cause as { status?: number }).status === 404
        )
          unavailable = true;
      }
    }
    const unsubscribe = subscribeToActivityEvents(
      data.eventsUrl,
      () => {},
      refresh,
      {
        onLiveStrength: ({ live }) => {
          if (live.progress.workoutId !== id) return;
          if (live.status === "discarded") {
            generation++;
            unavailable = true;
          } else {
            if (live.activityId) activityId = live.activityId;
            void refresh();
          }
        },
      },
    );
    return () => {
      generation++;
      unsubscribe();
    };
  });
</script>

<svelte:head><title>{workout.name} · Kondis</title></svelte:head>

<main class="mx-auto grid w-full max-w-2xl gap-5 px-4 py-6 sm:py-10">
  <header class="flex flex-wrap items-center gap-3">
    <span class="relative shrink-0">
      <UserAvatar name={athleteName} src={workout.athlete.avatarUrl} />
      {#if live}<LiveDot {paused} />{/if}
    </span>
    <div class="min-w-0 flex-1">
      <div class="flex items-start gap-2">
        <h1 class="min-w-0 text-xl leading-snug font-semibold">
          {workout.name}
        </h1>
        {#if live}<span class="mt-1 shrink-0"><LivePill {paused} /></span>{/if}
      </div>
      <p class="text-sm text-kumo-subtle">{athleteName}</p>
    </div>
    {#if live}
      <p class="text-xl font-semibold tabular-nums">
        {duration(
          elapsedSeconds(
            workout.startedAt,
            workout.pausedSeconds,
            workout.pausedAt,
            now,
          ),
        )}
      </p>
    {/if}
  </header>
  {#if activityId}
    <a
      class="font-medium text-kumo-link underline"
      href={`/activities/${activityId}`}>{t("strength_view_activity")}</a
    >
  {:else if unavailable}
    <p class="text-kumo-subtle">{t("strength_workout_unavailable")}</p>
  {/if}
  {#if !unavailable}
    <LoggedSets blocks={workout.blocks} unitSystem={data.unitSystem} />
  {/if}
</main>
