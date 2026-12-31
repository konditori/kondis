<script lang="ts">
  import LiveStrengthCard from "#lib/components/strength/LiveStrengthCard.svelte";
  import { fetchResponse, runRequest } from "#lib/effect.ts";

  import { onMount } from "svelte";
  import {
    Activity,
    ArrowLeft,
    Clock3,
    Link,
    Pause,
    Radio,
    Trash2,
    WifiOff,
  } from "@lucide/svelte";
  import { goto, invalidateAll } from "$app/navigation";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { ClipboardText } from "kumo-svelte/components/clipboard-text";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import LiveRouteMap from "#lib/components/LiveRouteMap.svelte";
  import { activityTypeLabel } from "#lib/activity-types.ts";
  import { forgetFeed } from "#lib/kept-feed.ts";
  import {
    followLiveActivity,
    followSharedLink,
    refreshLiveActivity,
  } from "#lib/live-activity.ts";
  import type { ActivityTypeSettingsOutput } from "#lib/api.ts";
  import type { LiveActivity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import { distance, duration } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";

  let {
    // Not $bindable, which would wrap every point of the route in a proxy on each poll.
    activity,
    endpoint,
    activityTypes,
    unitSystem,
    allowSharing = false,
    eventsUrl,
  }: {
    activity: LiveActivity;
    endpoint: string;
    activityTypes: ActivityTypeSettingsOutput[];
    unitSystem: UnitSystem;
    allowSharing?: boolean;
    /** For the owner. Whoever has only the link gets no events. */
    eventsUrl?: string;
  } = $props();
  let shareUrl = $state<string | null>(null);
  let shareCopied = $state(false);
  let shareError = $state<string | null>(null);
  let sharing = $state(false);
  let discarding = $state(false);
  let discardError = $state<string | null>(null);
  let resolvingFinishedActivity = $state(false);
  let now = $state(Date.now());
  const ageSeconds = $derived(
    activity.lastReceivedAt
      ? Math.max(
          0,
          Math.floor((now - Date.parse(activity.lastReceivedAt)) / 1000),
        )
      : null,
  );
  const connection = $derived(
    activity.status === "paused"
      ? "Paused"
      : activity.status === "ended"
        ? "Finished"
        : // Nothing arrives between the sets of a strength workout, however good the connection.
          activity.strength
          ? "Live"
          : ageSeconds === null || ageSeconds > 120
            ? "Connection lost"
            : ageSeconds > 30
              ? "Catching up"
              : "Live",
  );

  function connectionLabel(value: string) {
    if (value === "Paused") return t("paused");
    if (value === "Finished") return t("finished");
    if (value === "Connection lost") return t("connection_lost");
    if (value === "Catching up") return t("catching_up");
    return t("live");
  }

  onMount(() => {
    const resolveFinishedActivity = async () => {
      if (
        !allowSharing ||
        activity.status !== "ended" ||
        resolvingFinishedActivity
      )
        return;
      resolvingFinishedActivity = true;
      try {
        const response = await runRequest(
          fetchResponse(fetch, "/api/v1/activities?limit=50", {
            cache: "no-store",
          }),
        );
        if (!response.ok) return;
        const payload = (await response.json()) as {
          activities?: Array<{ id: string; sport: string; startedAt: string }>;
        };
        const startedAt = Date.parse(activity.startedAt);
        const matchingActivity = payload.activities
          ?.filter((candidate) => candidate.sport === activity.sport)
          .map((candidate) => ({
            candidate,
            distance: Math.abs(Date.parse(candidate.startedAt) - startedAt),
          }))
          .filter(({ distance }) => distance <= 5 * 60 * 1000)
          .sort((a, b) => a.distance - b.distance)[0]?.candidate;
        if (matchingActivity)
          window.location.replace(`/activity/${matchingActivity.id}`);
      } finally {
        resolvingFinishedActivity = false;
      }
    };
    const refresh = async () => {
      try {
        const refreshed = await refreshLiveActivity(activity, endpoint);
        if (refreshed?.status === "discarded") {
          // Whoever has only the link may have no account, so the page says that the link is unavailable.
          if (!allowSharing) await invalidateAll();
          // Discarded on another device. A discard on this page goes home by itself.
          else if (!discarding) {
            // The feed in memory still shows it.
            forgetFeed();
            await goto("/", { invalidateAll: true });
          }
          return;
        }
        if (refreshed) {
          activity = refreshed;
          await resolveFinishedActivity();
        }
      } catch {
        // The visible timestamp communicates a stale connection without hiding the route.
      }
    };
    void resolveFinishedActivity();
    const stopFollowing = eventsUrl
      ? followLiveActivity(() => activity, refresh, eventsUrl)
      : followSharedLink(() => activity, refresh);
    const clock = window.setInterval(() => (now = Date.now()), 1_000);
    return () => {
      stopFollowing();
      window.clearInterval(clock);
    };
  });

  async function createShare() {
    sharing = true;
    shareError = null;
    try {
      const response = await runRequest(
        fetchResponse(fetch, `/api/v1/live-activities/${activity.id}/share`, {
          method: "POST",
        }),
      );
      if (!response.ok) throw new Error(t("could_not_create_share_link"));
      const { token } = (await response.json()) as { token: string };
      shareUrl = `${window.location.origin}/live/${token}`;
      shareCopied = false;
      // Over plain HTTP there is no clipboard, and the browser can refuse. The card has its own copy button.
      if (navigator.clipboard)
        shareCopied = await navigator.clipboard.writeText(shareUrl).then(
          () => true,
          () => false,
        );
    } catch (error) {
      shareError =
        error instanceof Error
          ? error.message
          : t("could_not_create_share_link");
    } finally {
      sharing = false;
    }
  }

  async function discard() {
    if (!window.confirm(t("discard_live_activity_confirmation_prompt"))) return;
    discarding = true;
    discardError = null;
    try {
      const response = await runRequest(
        fetchResponse(fetch, `/api/v1/live-activities/${activity.id}`, {
          method: "DELETE",
        }),
      );
      if (!response.ok) throw new Error();
      await goto("/", { invalidateAll: true });
    } catch {
      discardError = t("could_not_discard_live_activity");
      discarding = false;
    }
  }
</script>

<section class="mx-auto grid w-full max-w-6xl gap-6 px-4 py-6 md:px-8 md:py-10">
  <header class="grid gap-5">
    <a
      class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
      href="/"
      data-sveltekit-preload-data="hover"
      ><ArrowLeft size={16} /> {t("all_activities")}</a
    >
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div class="grid gap-2">
        <p
          class={[
            "inline-flex w-max items-center gap-1.5 rounded-full px-2.5 py-0.5 text-base font-semibold",
            connection === "Live"
              ? "bg-kumo-danger text-white"
              : "bg-kumo-tint text-kumo-default",
          ]}
        >
          {#if connection === "Live"}<Radio
              size={14}
            />{:else if connection === "Paused"}<Pause
              size={14}
            />{:else if connection === "Connection lost"}<WifiOff
              size={14}
            />{:else}<Clock3 size={14} />{/if}
          {connectionLabel(connection)}
        </p>
        <h1 class="text-3xl font-semibold text-balance sm:text-4xl">
          {activity.status === "ended"
            ? t("live_activity_finished", {
                activity: activityTypeLabel(activityTypes, activity.sport),
              })
            : t("live_activity_in_progress", {
                activity: activityTypeLabel(activityTypes, activity.sport),
              })}
        </h1>
        {#if !activity.strength}<span class="text-base text-kumo-subtle"
            >{ageSeconds === null
              ? t("waiting_for_gps")
              : t("updated_seconds_ago", { seconds: ageSeconds })}</span
          >{/if}
      </div>
      {#if allowSharing}
        <div class="flex flex-wrap gap-2">
          {#if activity.status !== "ended"}
            <Button
              variant="secondary-destructive"
              icon={Trash2}
              onclick={discard}
              disabled={discarding}
              >{discarding ? t("discarding") : t("discard")}</Button
            >
          {/if}
          <Button
            variant="primary"
            icon={Link}
            onclick={createShare}
            disabled={sharing || discarding}
            >{sharing
              ? t("creating_share_link")
              : shareUrl
                ? t("new_share_link")
                : t("share_live")}</Button
          >
        </div>
      {/if}
    </div>
  </header>

  {#if shareUrl}
    <LayerCard class="grid gap-2 px-4 py-3">
      <strong class="text-base font-medium"
        >{shareCopied ? t("beacon_link_copied") : t("beacon_link")}</strong
      >
      <ClipboardText
        class="w-full"
        text={shareUrl}
        tooltip={{
          text: t("copy_to_clipboard"),
          copiedText: t("copied_to_clipboard"),
        }}
        labels={{ copyAction: t("copy_to_clipboard") }}
      />
    </LayerCard>
  {/if}
  {#if shareError}
    <Banner variant="error" text={shareError} />
  {/if}
  {#if discardError}
    <Banner variant="error" text={discardError} />
  {/if}

  {#if activity.strength}
    <LiveStrengthCard
      {activity}
      progress={activity.strength}
      {activityTypes}
      {unitSystem}
      {now}
      standalone
    />
  {:else}
    <LayerCard
      class="grid grid-cols-3 overflow-hidden"
      as="section"
      aria-label={t("activity_stats")}
    >
      {#each [{ label: t("distance"), value: distance(activity.distanceMeters, unitSystem) }, { label: t("elapsed"), value: duration(activity.elapsedSeconds) }, { label: t("gps_points"), value: String(activity.route.length) }] as stat, index (stat.label)}
        <article
          class={[
            "grid content-start gap-1.5 px-4 py-3.5",
            index > 0 && "border-l border-kumo-hairline",
          ]}
        >
          <span class="text-base text-kumo-subtle">{stat.label}</span>
          <strong
            class="text-[1.75rem] leading-8 font-semibold whitespace-nowrap tabular-nums sm:text-4xl"
            >{stat.value}</strong
          >
        </article>
      {/each}
    </LayerCard>

    <LayerCard
      as="section"
      class="relative h-[min(65vh,36rem)] min-h-80 overflow-hidden"
      aria-label={t("live_activity_route")}
    >
      <LiveRouteMap
        coordinates={activity.route}
        follow={connection === "Live"}
      />
      {#if activity.route.length === 0}
        <div
          class="absolute inset-0 z-[500] grid place-content-center justify-items-center gap-2 bg-kumo-base/80 text-base text-kumo-subtle backdrop-blur-sm"
        >
          <Activity size={22} />
          {t("waiting_for_first_gps_position")}
        </div>
      {/if}
    </LayerCard>
  {/if}
</section>
