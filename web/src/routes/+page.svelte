<script lang="ts">
  import { fetchResponse, runRequest } from "#lib/effect.ts";

  import {
    Activity as ActivityIcon,
    CloudOff,
    LoaderCircle,
  } from "@lucide/svelte";
  import { browser } from "$app/env";
  import { beforeNavigate, goto } from "$app/navigation";
  import { flushSync, onMount, tick, untrack } from "svelte";
  import { navigating, page } from "$app/state";
  import type { Snapshot } from "@sveltejs/kit";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import ActivityCard from "#lib/components/ActivityCard.svelte";
  import LiveStrengthCard from "#lib/components/strength/LiveStrengthCard.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import RouteMap from "#lib/components/RouteMap.svelte";
  import {
    FEED_PAGE_SIZE,
    socialControllerFeed,
    getSdkRequestOptions,
  } from "#lib/api.ts";
  import { coalesce } from "#lib/coalesce.ts";
  import {
    addFeedActivity,
    addFeedPage,
    feedDownTo,
    feedPlace,
    firstFeedPage,
    refreshFeed,
    reloadFeed,
    restoreFeed,
    type FeedPlace,
  } from "#lib/feed.ts";
  import {
    keepFeed,
    keepScrolledFeed,
    keptFeed,
    scrolledFeed,
    updateKeptFeed,
  } from "#lib/kept-feed.ts";
  import { applyLiveActivities } from "#lib/live-activity.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import type { Activity, ActivityPage, LiveActivity } from "#lib/types.ts";
  import { activityListPreload } from "#lib/activity-list-preload.ts";
  import { activityTypeLabel, sportIcon } from "#lib/activity-types.ts";
  import {
    distance,
    duration,
    localDate,
    localTime,
    pace,
  } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";

  const SEARCH_DELAY_MS = 200;
  const FEED_REFRESH_INTERVAL_MS = 3_000;
  const FEED_REFRESH_MAX = 50;
  const LIVE_ROUTE_REFRESH_INTERVAL_MS = 60_000;
  /** Cards added after each frame until the whole list is drawn. */
  const NEXT_CARDS = 5;
  /** Most cards are taller, so this many fill the view. */
  const SMALL_CARD_PX = 250;

  let { data } = $props();
  // After going back, the address with the search is the shallow one.
  let query = $state(
    (page.shallow?.url ?? page.url).searchParams.get("search") ?? "",
  );
  // Starts over when the server sends a new first page.
  let feed = $derived(firstFeedPage(data));
  // Raw: a list is only ever replaced, and proxies for every track point are expensive.
  let searchPage = $state.raw<ActivityPage | null>(null);
  let searchAppendedActivities = $state.raw<Activity[]>([]);
  let searchCursor = $state<string | null>(null);
  let searchTotal = $state<number>();
  let searchLoading = $state(untrack(() => query.trim().length > 0));
  let searchError = $state(false);
  let searchRetries = $state(0);
  let searchGeneration = 0;
  let loading = $state(false);
  let loadError = $state(false);
  // Of a feed from memory. A feed that never loaded is `data.unavailable`.
  let refreshError = $state(false);
  // The server-rendered list is only a snapshot: the page HTML may come from
  // the CDN cache, so the client reconciles live activities itself.
  let liveActivitiesOverride = $state.raw<LiveActivity[] | null>(null);
  let liveRefreshGeneration = 0;
  let now = $state(Date.now());
  const liveActivities = $derived(
    liveActivitiesOverride ?? data.liveActivities,
  );
  const hasSearch = $derived(query.trim().length > 0);
  const displayedActivities = $derived(
    hasSearch
      ? [...(searchPage?.activities ?? []), ...searchAppendedActivities]
      : feed.activities,
  );
  const displayedNextCursor = $derived(
    hasSearch ? searchCursor : feed.nextCursor,
  );
  // Drawing a whole page of cards takes a phone seconds, in which it shows nothing and answers no touch. So going to the
  // feed draws the ones in view first. The page from the server has all of them already.
  const firstCards =
    browser && document.documentElement.dataset.hydrated !== undefined
      ? Math.ceil(window.innerHeight / SMALL_CARD_PX) + 1
      : Infinity;
  /** Cards at the end that are not drawn yet. Counted from there, new activities at the top push none out of view. */
  let undrawn = $state(
    Math.max(0, untrack(() => feed.activities.length) - firstCards),
  );
  const drawnActivities = $derived(
    hasSearch || !undrawn
      ? displayedActivities
      : displayedActivities.slice(
          0,
          Math.max(firstCards, displayedActivities.length - undrawn),
        ),
  );
  let list = $state<HTMLElement>();
  const heading = $derived(
    hasSearch ? t("search_results_for", { query: query.trim() }) : t("home"),
  );
  const resultSummary = $derived(
    searchLoading
      ? t("loading")
      : searchTotal === undefined
        ? undefined
        : searchTotal === 1
          ? t("activity_found", { count: searchTotal })
          : t("activities_found", { count: searchTotal }),
  );

  onMount(() => {
    const clock = window.setInterval(() => (now = Date.now()), 1_000);
    return () => window.clearInterval(clock);
  });

  $effect(() => {
    const search = query.trim();
    void searchRetries;
    const generation = ++searchGeneration;
    searchError = false;
    searchAppendedActivities = [];
    searchCursor = null;
    searchTotal = undefined;
    const url = new URL(window.location.href);
    if (!search) {
      searchPage = null;
      searchLoading = false;
      if (url.searchParams.has("search")) {
        url.searchParams.delete("search");
        replaceAddress(url);
      }
      return;
    }

    searchLoading = true;
    const inAddress = url.searchParams.get("search") === search;
    const request = new AbortController();
    const start = () => {
      if (!inAddress) {
        url.searchParams.set("search", search);
        replaceAddress(url);
      }

      void runRequest(
        socialControllerFeed(
          { search, limit: FEED_PAGE_SIZE },
          { ...getSdkRequestOptions(), signal: request.signal },
        ),
      )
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
          if (generation !== searchGeneration) return;
          searchError = true;
          // The cards of the previous search.
          searchPage = null;
        })
        .finally(() => {
          if (generation === searchGeneration) searchLoading = false;
        });
    };
    const timer = setTimeout(start, inAddress ? 0 : SEARCH_DELAY_MS);

    return () => {
      clearTimeout(timer);
      request.abort();
    };
  });

  $effect(() => {
    if (!undrawn) return;
    const next = Math.max(0, undrawn - NEXT_CARDS);
    let timer: ReturnType<typeof setTimeout>;
    const add = () => (timer = setTimeout(() => (undrawn = next)));
    // A hidden tab has no frames.
    if (document.hidden) add();
    const frame = requestAnimationFrame(add);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });

  /** How many cards it takes to fill the view and the screen below it. */
  function cardsToView() {
    const cards = [...(list?.children ?? [])];
    const below = cards.findIndex(
      (card) => card.getBoundingClientRect().top > 2 * window.innerHeight,
    );
    return below < 0 ? cards.length : below;
  }

  beforeNavigate(() => updateKeptFeed(feed, liveActivities));

  $effect(() => {
    void refreshLiveActivities();
    // A feed from memory is shown at once, and is then brought up to date.
    let outdated = data.kept;
    refreshError = false;
    const feedRefresh = coalesce(async () => {
      if (!outdated) return refreshRecent();
      try {
        await reloadFirstPage();
        outdated = refreshError = false;
      } catch {
        refreshError = true;
      }
    }, FEED_REFRESH_INTERVAL_MS);
    if (outdated) feedRefresh.schedule();
    const liveRouteRefresh = coalesce(
      refreshLiveActivities,
      LIVE_ROUTE_REFRESH_INTERVAL_MS,
    );
    const unsubscribe = subscribeToActivityEvents(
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
          const { id, likeCount } = event.activity;
          const update = (list: Activity[]) =>
            list.map((activity) =>
              activity.id === id ? { ...activity, likeCount } : activity,
            );
          feed = { ...feed, activities: update(feed.activities) };
          if (searchPage)
            searchPage = {
              ...searchPage,
              activities: update(searchPage.activities),
            };
          searchAppendedActivities = update(searchAppendedActivities);
          return;
        }
        if (
          event.type !== "activity.created" &&
          event.type !== "activity.updated"
        )
          return;
        const updated = addFeedActivity(feed, event.activity);
        // An activity from below the loaded part of the feed comes with loadMore.
        if (updated === feed) return;
        feed = updated;
        feedRefresh.schedule();
      },
      (missedEvents) => {
        void refreshLiveActivities();
        // Offline, or without a server, until now.
        if (outdated || missedEvents) feedRefresh.schedule();
      },
      {
        onLiveStrength: ({ live }) => {
          const current = liveActivitiesOverride ?? data.liveActivities;
          if (live.status === "ended" || live.status === "discarded") {
            liveRefreshGeneration++;
            liveActivitiesOverride = current.filter(({ id }) => id !== live.id);
            return;
          }
          if (!current.some(({ id }) => id === live.id)) {
            void refreshLiveActivities();
            return;
          }
          liveRefreshGeneration++;
          liveActivitiesOverride = current.map((activity) =>
            activity.id === live.id
              ? { ...activity, status: live.status, strength: live.progress }
              : activity,
          );
        },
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
          // Recorders send several points at once and the event has only the last one. The route is
          // drawn straight to it until a refresh brings the points between.
          if (event.activity.lastSequence > currentActivity.lastSequence + 1)
            liveRouteRefresh.schedule();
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
                    event.activity.position &&
                    event.activity.lastSequence > activity.lastSequence
                      ? [...activity.route, event.activity.position]
                      : activity.route,
                }
              : activity,
          );
        },
      },
    );
    return () => {
      unsubscribe();
      feedRefresh.cancel();
      liveRouteRefresh.cancel();
    };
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

  /** Shallow: the feed below the search stays loaded, so the server has nothing to do for a new address. */
  function replaceAddress(url: URL) {
    // It would cancel a navigation that is still loading.
    if (untrack(() => navigating.to)) return;
    void goto(url, { shallow: true, replace: true });
  }

  async function refreshLiveActivities() {
    const generation = ++liveRefreshGeneration;
    const before = untrack(() => liveActivities);
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/live-activities", {
          cache: "no-store",
        }),
      );
      if (!response.ok) return;
      const activities = (await response.json()) as LiveActivity[];
      if (generation === liveRefreshGeneration)
        liveActivitiesOverride = applyLiveActivities(
          activities,
          before,
          liveActivities,
        );
    } catch {
      // The socket will retry and reconcile again after reconnecting.
    }
  }

  async function reloadFirstPage() {
    const page = (await runRequest(
      socialControllerFeed({ limit: FEED_PAGE_SIZE }, getSdkRequestOptions()),
    )) as unknown as ActivityPage;
    feed = reloadFeed(feed, page);
    if (keptFeed()) keepFeed({ ...page, liveActivities });
  }

  async function refreshRecent() {
    const limit = Math.min(
      Math.max(feed.activities.length, FEED_PAGE_SIZE),
      FEED_REFRESH_MAX,
    );
    try {
      const newest = (await runRequest(
        socialControllerFeed({ limit }, getSdkRequestOptions()),
      )) as unknown as ActivityPage;
      feed = refreshFeed(feed, newest);
    } catch {
      // The socket will retry and reconcile again after reconnecting.
    }
  }

  async function loadMore() {
    if (!displayedNextCursor || loading) return;

    loading = true;
    loadError = false;
    try {
      await (hasSearch ? loadMoreResults() : loadMoreFeed());
    } catch {
      loadError = true;
    } finally {
      loading = false;
    }
  }

  async function loadMoreResults() {
    const generation = searchGeneration;
    const page = (await runRequest(
      socialControllerFeed(
        { cursor: searchCursor!, search: query.trim(), limit: FEED_PAGE_SIZE },
        getSdkRequestOptions(),
      ),
    )) as unknown as ActivityPage;
    if (generation !== searchGeneration) return;
    const existing = new Set(displayedActivities.map(({ id }) => id));
    searchAppendedActivities = [
      ...searchAppendedActivities,
      ...page.activities.filter(({ id }) => !existing.has(id)),
    ];
    searchCursor = page.nextCursor;
    searchTotal = page.total;
  }

  async function loadMoreFeed() {
    const cursor = feed.nextCursor!;
    feed = { ...feed, pageCursor: cursor };
    const page = (await runRequest(
      socialControllerFeed(
        { cursor, limit: FEED_PAGE_SIZE },
        getSdkRequestOptions(),
      ),
    )) as unknown as ActivityPage;
    // Otherwise the server sent a new first page meanwhile.
    if (feed.pageCursor === cursor) feed = addFeedPage(feed, page);
  }

  function infiniteScroll(node: HTMLElement, _loading: boolean) {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting))
          void loadMore();
      },
      { rootMargin: "500px 0px" },
    );
    observer.observe(node);
    return {
      update(loading: boolean) {
        // After an error the button or the next scroll tries again.
        if (loading || loadError) return;
        // A page can add few cards or none. The end is then still in view, which the observer only
        // reports to a new observation.
        observer.unobserve(node);
        observer.observe(node);
      },
      destroy: () => observer.disconnect(),
    };
  }

  function clearSearch() {
    query = "";
  }

  type ActivityListSnapshot = {
    cards?: number;
    /** Not the activities: SvelteKit keeps every visit's snapshot for as long as the tab is open. */
    place?: FeedPlace;
    query: string;
    scrollY: number;
  };

  let restoring: ActivityListSnapshot | undefined;

  export const snapshot: Snapshot<ActivityListSnapshot> = {
    // Leaving again before the scroll position is back must not lose it.
    capture: () => {
      if (restoring) return restoring;
      keepScrolledFeed(feed, data.user?.id);
      return {
        cards: cardsToView(),
        place: feedPlace(feed),
        query,
        scrollY: window.scrollY,
      };
    },
    restore: (value) => {
      const loaded = scrolledFeed(data.user?.id);
      // A feed that was not scrolled, or that is no longer there, starts with its first page.
      if (value.place && loaded)
        feed = restoreFeed(feed, feedDownTo(loaded, value.place));
      query = value.query;
      // The view needs its cards before it can scroll to them.
      undrawn = Math.max(
        0,
        feed.activities.length - Math.max(firstCards, value.cards ?? Infinity),
      );
      restoring = value;

      // SvelteKit restores its scroll position before snapshots. Wait until the
      // restored activities have rebuilt the page height, then restore it again.
      void tick().then(() =>
        requestAnimationFrame(() => {
          restoring = undefined;
          // The cards can have become smaller, such as after turning the phone.
          if (
            value.scrollY + window.innerHeight >
            document.documentElement.scrollHeight
          )
            flushSync(() => (undrawn = 0));
          window.scrollTo({ top: value.scrollY });
        }),
      );
    },
  };
</script>

<svelte:head><title>{t("activities")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-3 py-6 sm:px-4 md:px-8 md:py-10">
  {#if hasSearch}
    <PageHeader title={heading} description={resultSummary} />
    {#if searchError}
      <Banner class="mb-6" variant="error" title={t("error_generic")}>
        {#snippet action()}
          <Banner.Action variant="secondary" onclick={() => searchRetries++}
            >{t("try_again")}</Banner.Action
          >
        {/snippet}
      </Banner>
    {/if}
  {/if}

  {#if data.unavailable || refreshError}
    <Banner
      class="notice mb-6"
      variant="alert"
      icon={CloudOff}
      title={t("server_unavailable")}
      description={t("start_api_to_load_activities")}
    />
  {/if}

  {#if liveActivities.length}
    <section class="mb-6 grid gap-4" aria-label={t("live_activities")}>
      {#each liveActivities as activity (activity.id)}
        {#if activity.strength}
          <LiveStrengthCard {activity} progress={activity.strength} {now} />
        {:else}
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
          <LayerCard
            as="article"
            class="activity-card live-activity-card overflow-hidden ring-signal"
          >
            <a
              class="activity-card-summary grid gap-4 px-4 pt-4 pb-5 sm:px-5"
              href={`/activity/${activity.id}`}
            >
              <div class="flex items-start gap-3">
                <span
                  class="relative grid size-10 shrink-0 place-items-center rounded-full bg-signal-soft text-signal-text"
                >
                  <Icon size={20} strokeWidth={1.75} />
                  <span
                    class={[
                      "absolute -top-0.5 -right-0.5 size-3 rounded-full ring-2 ring-kumo-base",
                      activity.status === "paused"
                        ? "bg-kumo-interact"
                        : "live-activity-dot bg-kumo-danger",
                    ]}
                    aria-label={t("live_recording")}
                    role="img"
                  ></span>
                </span>
                <div class="grid min-w-0 flex-1 gap-1.5">
                  <h3 class="flex items-center gap-2 text-lg font-semibold">
                    {activityTypeLabel(data.activityTypes, activity.sport)}
                    <span
                      class="grid h-5 place-items-center rounded-full bg-kumo-danger px-2 pb-0.5 text-xs leading-none font-semibold text-white"
                      >{activity.status === "paused"
                        ? t("paused")
                        : t("live")}</span
                    >
                  </h3>
                  <p
                    class="flex flex-wrap gap-x-3 gap-y-0.5 text-base text-kumo-subtle"
                  >
                    <span>{localDate(activity.startedAt)}</span><span
                      >{localTime(activity.startedAt)}</span
                    ><span
                      >{ageSeconds === null
                        ? t("waiting_for_gps")
                        : t("updated_seconds_ago", {
                            seconds: ageSeconds,
                          })}</span
                    >
                  </p>
                </div>
              </div>
              <div class="activity-feed-stats grid grid-flow-col auto-cols-fr">
                {#each [{ key: "distance", label: t("distance"), value: distance(activity.distanceMeters, data.unitSystem) }, { key: "average", label: t("pace"), value: pace(averageSpeed, data.unitSystem) }, { key: "time", label: t("moving_time"), value: duration(activity.elapsedSeconds) }] as stat (stat.key)}
                  <div
                    class={`activity-stat stat-${stat.key} grid content-start gap-1 border-l border-kumo-hairline px-4 first:border-l-0 first:pl-0`}
                  >
                    <span class="truncate text-base text-kumo-subtle"
                      >{stat.label}</span
                    >
                    <strong
                      class="text-2xl leading-8 font-semibold whitespace-nowrap tabular-nums sm:text-[1.75rem]"
                      >{stat.value}</strong
                    >
                  </div>
                {/each}
              </div>
            </a>
            {#if activity.route.length >= 2}
              <a class="block" href={`/activity/${activity.id}`}>
                <div class="activity-card-map pointer-events-none h-52 sm:h-64">
                  <RouteMap
                    coordinates={activity.route}
                    compact
                    live
                    showEndpoints={false}
                  />
                </div>
              </a>
            {/if}
          </LayerCard>
        {/if}
      {/each}
    </section>
  {/if}

  {#if displayedActivities.length}
    <div
      class="grid gap-4"
      bind:this={list}
      data-sveltekit-preload-code="hover"
      data-sveltekit-preload-data={activityListPreload()}
    >
      {#each drawnActivities as activity (activity.id)}
        <ActivityCard
          {activity}
          activityTypes={data.activityTypes}
          unitSystem={data.unitSystem}
          viewerId={data.user?.id}
        />
      {/each}
    </div>
    {#if displayedNextCursor && (hasSearch || !undrawn)}
      <div
        class="flex min-h-20 items-center justify-center gap-2 text-base text-kumo-subtle"
        use:infiniteScroll={loading}
        aria-live="polite"
      >
        {#if loading}<LoaderCircle class="animate-spin" size={18} />
          {t("loading_more_activities")}
        {:else if loadError}<Button
            variant="secondary"
            onclick={() => void loadMore()}>{t("could_not_load_more")}</Button
          >
        {/if}
      </div>
    {/if}
  {:else if !data.unavailable && !searchLoading && !searchError}
    <LayerCard class="empty-state">
      <Empty
        size="lg"
        title={query
          ? t("no_matching_activities")
          : t("first_activity_starts_here")}
        description={query
          ? t("try_different_activity_search")
          : t("first_activity_hint")}
      >
        {#snippet icon()}<ActivityIcon size={32} strokeWidth={1.5} />{/snippet}
      </Empty>
    </LayerCard>
  {/if}
</div>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .live-activity-dot {
      animation: live-dot-fade 4s ease-in-out infinite;
    }
  }

  @keyframes live-dot-fade {
    50% {
      opacity: 0.3;
    }
  }
</style>
