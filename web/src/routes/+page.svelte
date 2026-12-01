<script lang="ts">
  import { fetchResponse, runRequest } from "$lib/effect";

  import {
    Activity as ActivityIcon,
    CloudOff,
    LoaderCircle,
  } from "@lucide/svelte";
  import { goto } from "$app/navigation";
  import { onMount, tick } from "svelte";
  import { page } from "$app/state";
  import type { Snapshot } from "@sveltejs/kit";
  import ActivityCard from "$lib/components/ActivityCard.svelte";
  import RouteMap from "$lib/components/RouteMap.svelte";
  import { socialControllerFeed, getSdkRequestOptions } from "$lib/api";
  import { subscribeToActivityEvents } from "$lib/realtime";
  import type { Activity, ActivityPage, LiveActivity } from "$lib/types";
  import { activityTypeLabel, sportIcon } from "$lib/activity-types";
  import {
    distance,
    duration,
    elevation,
    localDate,
    localTime,
    pace,
  } from "$lib/format";
  import { t } from "$lib/i18n";

  let { data } = $props();
  let query = $state(page.url.searchParams.get("search") ?? "");
  let appendedActivities = $state<Activity[]>([]);
  let cursorOverride = $state<string | null>();
  let totalOverride = $state<number>();
  let searchPage = $state<ActivityPage | null>(null);
  let searchAppendedActivities = $state<Activity[]>([]);
  let searchCursor = $state<string | null>(null);
  let searchTotal = $state<number>();
  let searchLoading = $state(false);
  let searchError = $state(false);
  let searchGeneration = 0;
  let loading = $state(false);
  let loadError = $state(false);
  // The server-rendered list is only a snapshot: the page HTML may come from
  // the CDN cache, so the client reconciles live activities itself.
  let liveActivitiesOverride = $state<LiveActivity[] | null>(null);
  let now = $state(Date.now());
  const liveActivities = $derived(
    liveActivitiesOverride ?? data.liveActivities,
  );
  const activities = $derived.by(() => {
    const byActivity = new Map(
      data.activities.map((activity) => [activity.id, activity]),
    );
    for (const activity of appendedActivities)
      byActivity.set(activity.id, activity);
    return [...byActivity.values()].sort(
      (a, b) =>
        b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id),
    );
  });
  const nextCursor = $derived(
    cursorOverride === undefined ? data.nextCursor : cursorOverride,
  );
  const total = $derived(totalOverride ?? data.total);
  const hasSearch = $derived(query.trim().length > 0);
  const displayedActivities = $derived(
    hasSearch
      ? [...(searchPage?.activities ?? []), ...searchAppendedActivities]
      : activities,
  );
  const displayedNextCursor = $derived(hasSearch ? searchCursor : nextCursor);
  const displayedTotal = $derived(hasSearch ? (searchTotal ?? 0) : total);
  const heading = $derived(
    hasSearch ? t("search_results_for", { query: query.trim() }) : t("home"),
  );
  const resultSummary = $derived(
    displayedTotal === 1
      ? t("activity_found", { count: displayedTotal })
      : t("activities_found", { count: displayedTotal }),
  );

  onMount(() => {
    const clock = window.setInterval(() => (now = Date.now()), 1_000);
    return () => window.clearInterval(clock);
  });

  $effect(() => {
    if (data.activities) {
      appendedActivities = [];
      cursorOverride = undefined;
      totalOverride = undefined;
    }
  });

  $effect(() => {
    const search = query.trim();
    const generation = ++searchGeneration;
    searchError = false;
    searchAppendedActivities = [];
    searchCursor = null;
    searchTotal = undefined;
    if (!search) {
      searchPage = null;
      searchLoading = false;
      const url = new URL(page.url);
      if (url.searchParams.has("search")) {
        url.searchParams.delete("search");
        void goto(url, { replaceState: true, keepFocus: true, noScroll: true });
      }
      return;
    }

    searchLoading = true;
    const timer = setTimeout(() => {
      const url = new URL(page.url);
      url.searchParams.set("search", search);
      if (url.href !== page.url.href) {
        void goto(url, { replaceState: true, keepFocus: true, noScroll: true });
      }

      void runRequest(socialControllerFeed({ search }, getSdkRequestOptions()))
        .then((page: unknown) => {
          if (generation !== searchGeneration) return;
          const nextPage = page as ActivityPage;
          const sameActivities =
            searchPage &&
            searchPage.total === nextPage.total &&
            searchPage.activities.length === nextPage.activities.length &&
            searchPage.activities.every(
              (activity, index) =>
                activity.id === nextPage.activities[index]?.id,
            );
          if (!sameActivities) searchPage = nextPage;
          searchCursor = nextPage.nextCursor;
          searchTotal = nextPage.total;
        })
        .catch(() => {
          if (generation === searchGeneration) searchError = true;
        })
        .finally(() => {
          if (generation === searchGeneration) searchLoading = false;
        });
    }, 50);

    return () => clearTimeout(timer);
  });

  $effect(() => {
    void refreshLiveActivities();
    return subscribeToActivityEvents(
      data.eventsUrl,
      (event) => {
        if (
          event.type === "activity.best-efforts.available" ||
          event.type === "activity.comment.created" ||
          event.type === "activity.comment.updated" ||
          event.type === "activity.comment.deleted"
        )
          return;
        if (event.type === "activity.like.updated") {
          const current = displayedActivities.find(
            (activity) => activity.id === event.activity.id,
          );
          if (current) {
            appendedActivities = [
              ...appendedActivities.filter(({ id }) => id !== current.id),
              { ...current, likeCount: event.activity.likeCount },
            ];
          }
          return;
        }
        if (
          event.type !== "activity.created" &&
          event.type !== "activity.updated"
        )
          return;
        const { activity } = event;
        appendedActivities = [
          ...appendedActivities.filter(({ id }) => id !== activity.id),
          activity,
        ];
        void refreshRecent();
      },
      () => void refreshLiveActivities(),
      {
        onLiveActivity: (event) => {
          const current = liveActivitiesOverride ?? data.liveActivities;
          const known = current.some(({ id }) => id === event.activity.id);
          if (!known || event.activity.status === "ended") {
            void refreshLiveActivities();
            return;
          }
          const currentActivity = current.find(
            ({ id }) => id === event.activity.id,
          )!;
          const sequenceGap =
            event.activity.lastSequence > currentActivity.lastSequence + 1;
          if (sequenceGap) {
            void refreshLiveActivities();
          }
          liveActivitiesOverride = current.map((activity) =>
            activity.id === event.activity.id
              ? {
                  ...activity,
                  status: event.activity.status,
                  elapsedSeconds: event.activity.elapsedSeconds,
                  distanceMeters: event.activity.distanceMeters,
                  lastSequence: event.activity.lastSequence,
                  lastReceivedAt: new Date().toISOString(),
                  route:
                    event.activity.lastSequence === activity.lastSequence + 1
                      ? [...activity.route, event.activity.position]
                      : activity.route,
                }
              : activity,
          );
        },
      },
    );
  });

  $effect(() => {
    const handleClearSearch = () => clearSearch();
    const handleSearch = (event: Event) => {
      query = String((event as CustomEvent<string>).detail ?? "");
    };
    window.addEventListener("kondis:clear-search", handleClearSearch);
    window.addEventListener("kondis:search", handleSearch);
    return () => {
      window.removeEventListener("kondis:clear-search", handleClearSearch);
      window.removeEventListener("kondis:search", handleSearch);
    };
  });

  async function refreshLiveActivities() {
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/live-activities", {
          cache: "no-store",
        }),
      );
      if (!response.ok) return;
      liveActivitiesOverride = (await response.json()) as LiveActivity[];
    } catch {
      // The socket will retry and reconcile again after reconnecting.
    }
  }

  async function refreshRecent() {
    try {
      const page = (await runRequest(
        socialControllerFeed({}, getSdkRequestOptions()),
      )) as unknown as ActivityPage;
      const refreshedUploads = new Set(page.activities.map(({ id }) => id));
      appendedActivities = [
        ...appendedActivities.filter(({ id }) => !refreshedUploads.has(id)),
        ...page.activities,
      ];
      totalOverride = page.total;
    } catch {
      // The socket will retry and reconcile again after reconnecting.
    }
  }

  async function loadMore() {
    if (!(hasSearch ? searchCursor : nextCursor) || loading) return;

    loading = true;
    loadError = false;
    try {
      const page = (await runRequest(
        socialControllerFeed(
          hasSearch
            ? { cursor: searchCursor!, search: query.trim() }
            : { cursor: nextCursor! },
          getSdkRequestOptions(),
        ),
      )) as unknown as ActivityPage;
      if (hasSearch) {
        const existing = new Set(displayedActivities.map(({ id }) => id));
        searchAppendedActivities = [
          ...searchAppendedActivities,
          ...page.activities.filter(({ id }) => !existing.has(id)),
        ];
        searchCursor = page.nextCursor;
        searchTotal = page.total;
      } else {
        const existing = new Set(activities.map(({ id }) => id));
        appendedActivities = [
          ...appendedActivities,
          ...page.activities.filter(({ id }) => !existing.has(id)),
        ];
        cursorOverride = page.nextCursor;
        totalOverride = page.total;
      }
    } catch {
      loadError = true;
    } finally {
      loading = false;
    }
  }

  function infiniteScroll(node: HTMLElement) {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting))
          void loadMore();
      },
      { rootMargin: "500px 0px" },
    );
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  function clearSearch() {
    query = "";
  }

  type ActivityListSnapshot = {
    appendedActivities: Activity[];
    cursorOverride?: string | null;
    totalOverride?: number;
    query: string;
    scrollY: number;
  };

  export const snapshot: Snapshot<ActivityListSnapshot> = {
    capture: () => ({
      appendedActivities,
      cursorOverride,
      totalOverride,
      query,
      scrollY: window.scrollY,
    }),
    restore: (value) => {
      appendedActivities = value.appendedActivities;
      cursorOverride = value.cursorOverride;
      totalOverride = value.totalOverride;
      query = value.query;

      // SvelteKit restores its scroll position before snapshots. Wait until the
      // restored activities have rebuilt the page height, then restore it again.
      void tick().then(() =>
        requestAnimationFrame(() => window.scrollTo({ top: value.scrollY })),
      );
    },
  };
</script>

<svelte:head><title>{t("activities")} · Kondis</title></svelte:head>

<div class="page-shell home-page">
  {#if hasSearch}
    <header class="page-header">
      <div>
        <h1>{heading}</h1>
        <p>{resultSummary}</p>
      </div>
    </header>
  {/if}

  {#if data.unavailable}
    <div class="notice">
      <CloudOff size={20} /><span
        ><strong>{t("server_unavailable")}</strong>
        {t("start_api_to_load_activities")}</span
      >
    </div>
  {/if}

  {#if liveActivities.length}
    <section class="live-activity-list" aria-label={t("live_activities")}>
      {#each liveActivities as activity (activity.id)}
        {@const Icon = sportIcon(activity.sport)}
        {@const ageSeconds = activity.lastReceivedAt
          ? Math.max(
              0,
              Math.floor((now - Date.parse(activity.lastReceivedAt)) / 1000),
            )
          : null}
        {@const averageSpeed =
          activity.elapsedSeconds > 0
            ? activity.distanceMeters / activity.elapsedSeconds
            : null}
        <article class="activity-card live-activity-card">
          <a class="activity-card-summary" href={`/activity/${activity.id}`}>
            <div class="sport-badge">
              <Icon size={24} strokeWidth={1.8} />
              <span class="live-label">{t("live").toUpperCase()}</span>
              <span
                class:paused={activity.status === "paused"}
                class="live-beacon"
                aria-label={t("live_recording")}
              ></span>
            </div>
            <div class="activity-primary">
              <div class="activity-title">
                <h3>{activityTypeLabel(data.activityTypes, activity.sport)}</h3>
              </div>
              <p>
                {localDate(activity.startedAt)} · {localTime(
                  activity.startedAt,
                )} ·
                {activity.status === "paused" ? t("paused") : t("live")}
              </p>
              <span class="live-updated"
                >{ageSeconds === null
                  ? t("waiting_for_gps")
                  : t("updated_seconds_ago", { seconds: ageSeconds })}</span
              >
            </div>
            <div class="activity-feed-stats">
              <div class="activity-stat stat-distance">
                <strong
                  >{distance(activity.distanceMeters, data.unitSystem)}</strong
                ><small>{t("distance")}</small>
              </div>
              <div class="activity-stat stat-average">
                <strong>{pace(averageSpeed, data.unitSystem)}</strong><small
                  >{t("pace")}</small
                >
              </div>
              <div class="activity-stat stat-time">
                <strong>{duration(activity.elapsedSeconds)}</strong><small
                  >{t("moving_time")}</small
                >
              </div>
              <div class="activity-stat stat-elevation">
                <strong>{elevation(null, data.unitSystem)}</strong><small
                  >{t("elevation")}</small
                >
              </div>
            </div>
          </a>
          {#if activity.route.length >= 2}
            <a
              class="activity-card-media-link"
              href={`/activity/${activity.id}`}
            >
              <div class="activity-card-media">
                <div class="activity-card-map live-list-map">
                  <RouteMap
                    coordinates={activity.route}
                    compact
                    showEndpoints={false}
                  />
                </div>
              </div>
            </a>
          {/if}
        </article>
      {/each}
    </section>
  {/if}

  {#if displayedActivities.length}
    <div class="activity-list">
      {#each displayedActivities as activity (activity.id)}
        <ActivityCard
          {activity}
          activityTypes={data.activityTypes}
          unitSystem={data.unitSystem}
          viewerId={data.user?.id}
        />
      {/each}
    </div>
    {#if displayedNextCursor}
      <div class="load-more" use:infiniteScroll aria-live="polite">
        {#if loading}<LoaderCircle class="spin" size={18} />
          {t("loading_more_activities")}
        {:else if loadError}<button onclick={() => void loadMore()}
            >{t("could_not_load_more")}</button
          >
        {/if}
      </div>
    {/if}
  {:else if !data.unavailable && !searchLoading}
    <div class="empty-state">
      <span class="empty-icon"><ActivityIcon size={28} /></span>
      <h2>
        {query ? t("no_matching_activities") : t("first_activity_starts_here")}
      </h2>
      <p>
        {query ? t("try_different_activity_search") : t("first_activity_hint")}
      </p>
    </div>
  {/if}
</div>
