<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import { snapshot } from "$app/navigation";
  import type * as Micro from "effect/Micro";
  import { tick, untrack } from "svelte";

  import type { ProfileRecordsDtoOutput } from "@kondis/sdk";
  import {
    Activity as ActivityIcon,
    Flag,
    Lock,
    UserMinus,
    UserPlus,
  } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Loader } from "kumo-svelte/components/loader";
  import ActivityLog from "#lib/components/profile/ActivityLog.svelte";
  import ProfileRecords from "#lib/components/profile/ProfileRecords.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import {
    getSdkRequestOptions,
    socialControllerActivities,
    socialControllerActivityTotals,
    socialControllerBlock,
    socialControllerCancel,
    socialControllerPerson,
    socialControllerRecords,
    socialControllerSend,
    socialControllerUnblock,
    socialControllerUnfollow,
    type ActivityTypeSettingsOutput,
  } from "#lib/api.ts";
  import {
    afterHydration,
    browserTimeZone,
    FIRST_ROWS,
    PROFILE_PAGE_SIZE,
    type FirstProfile,
  } from "#lib/first-answers.ts";
  import { onNearEnd } from "#lib/near-end.ts";
  import { summarizeMonths, type MonthSummary } from "#lib/profile-log.ts";
  import type { Activity, ActivityPage } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { t } from "#lib/i18n.ts";

  let {
    id,
    viewerId,
    activityTypes,
    unitSystem,
    first,
  }: {
    id: string;
    viewerId?: string;
    activityTypes: ActivityTypeSettingsOutput[];
    unitSystem: UnitSystem;
    /** The answers that a new document came with. */
    first: FirstProfile | null;
  } = $props();

  type Person = Micro.Micro.Success<ReturnType<typeof socialControllerPerson>>;
  /** The most rows the server gives at once. */
  const MAX_PAGE_SIZE = 100;
  // The server draws the log only with all its answers, like the browser does.
  let given = untrack(() => first);
  const drawn = given?.page && given.totals && given.records ? given : null;
  // Activities saved without a UTC offset are read in the viewer's zone, here and in the month totals. A page is
  // hydrated in the zone it was drawn in.
  let timeZone = $state(drawn?.timeZone ?? browserTimeZone());
  let rows = $state(drawn ? FIRST_ROWS : Infinity);

  let profile = $state<Person | null>(given?.person ?? null);
  let activities = $state.raw<Activity[]>(drawn?.page?.activities ?? []);
  let nextCursor = $state<string | null>(drawn?.page?.nextCursor ?? null);
  let totals = $state<Map<string, MonthSummary>>(
    summarizeMonths(drawn?.totals?.months ?? []),
  );
  let records = $state<ProfileRecordsDtoOutput | null>(drawn?.records ?? null);
  let loading = $state(!drawn);
  let loadingMore = $state(false);
  let error = $state("");
  let moreError = $state("");
  let updating = $state(false);
  let sentinel = $state<HTMLElement | null>(null);

  const own = $derived(profile !== null && viewerId === profile.user.id);
  const visible = $derived(
    profile !== null &&
      (own ||
        (profile.relation.following && !profile.relation.blockedByViewer)),
  );

  /** The place to go back to. Set until the log is there again, so leaving before that does not lose it. */
  let saved: { rows: number; scrollY: number } | undefined;
  /** Where the page was before the log was there, to tell whether the person has scrolled since. */
  let startY = 0;

  // Only the number of rows is kept: the rows are loaded again, so that a changed or deleted one is right.
  snapshot<{ rows: number; scrollY: number }>({
    id: "profile-log",
    capture: () => saved ?? { rows: activities.length, scrollY },
    restore: (value) => {
      saved = value;
      startY = scrollY;
    },
    reset: () => (saved = undefined),
  });

  /** One page of the log, without the route tracks, which it does not draw. */
  async function loadActivities(
    personId: string,
    cursor?: string,
    limit = PROFILE_PAGE_SIZE,
  ) {
    return (await runRequest(
      socialControllerActivities(
        { id: personId, cursor, limit, track: "none" },
        getSdkRequestOptions(),
      ),
    )) as unknown as ActivityPage;
  }

  function addPage(page: ActivityPage) {
    const seen = new Set(activities.map((activity) => activity.id));
    activities = [
      ...activities,
      ...page.activities.filter((activity) => !seen.has(activity.id)),
    ];
    nextCursor = page.nextCursor;
  }

  /** The page came with these answers. This asks for the ones that are missing. */
  async function loadRest(answers: FirstProfile, signal: AbortSignal) {
    await afterHydration();
    if (signal.aborted) return;
    rows = Infinity;
    if (!visible) {
      loading = false;
      return;
    }
    const { id: personId, page } = answers;
    const options = getSdkRequestOptions();
    timeZone = browserTimeZone();
    await showLog(
      personId,
      Promise.all([
        page ?? loadActivities(personId).catch(() => null),
        (answers.timeZone === timeZone && answers.totals) ||
          runRequest(
            socialControllerActivityTotals({ id: personId, timeZone }, options),
          ).catch(() => null),
        answers.records ??
          runRequest(socialControllerRecords({ id: personId }, options)).catch(
            () => null,
          ),
      ]),
      signal,
    );
  }

  /** `signal` is aborted when another person or page is opened, which this must then leave alone. */
  async function load(personId: string, signal: AbortSignal) {
    loading = true;
    loadingMore = false;
    error = "";
    activities = [];
    nextCursor = null;
    totals = new Map();
    records = null;
    const options = getSdkRequestOptions();
    // The log, its month totals and the records load along with the person. The server refuses them for a person
    // the viewer does not follow, and a failed records call only hides that row.
    const log = Promise.all([
      loadActivities(personId).catch(() => null),
      runRequest(
        socialControllerActivityTotals({ id: personId, timeZone }, options),
      ).catch(() => null),
      runRequest(socialControllerRecords({ id: personId }, options)).catch(
        () => null,
      ),
    ]);
    const person = await runRequest(
      socialControllerPerson({ id: personId }, options),
    ).catch(() => null);
    if (signal.aborted) return;
    profile = person;
    if (!profile) {
      error = t("profile_unavailable");
      loading = false;
      return;
    }
    if (visible) await showLog(personId, log, signal);
    else loading = false;
  }

  /** Shows the log once its answers are there, at the place to go back to if there is one. */
  async function showLog(
    personId: string,
    log: Promise<
      [
        ActivityPage | null,
        FirstProfile["totals"],
        ProfileRecordsDtoOutput | null,
      ]
    >,
    signal: AbortSignal,
  ) {
    const [page, monthTotals, profileRecords] = await log;
    if (signal.aborted) return;
    if (!page) error = t("profile_unavailable");
    // A new document may show this page already.
    else if (loading) addPage(page);
    // Keeps the end of a log that is shown from loading the same rows.
    loadingMore = saved !== undefined;
    while (saved && nextCursor && activities.length < saved.rows) {
      const more = await loadActivities(
        personId,
        nextCursor,
        Math.min(MAX_PAGE_SIZE, saved.rows - activities.length),
      ).catch(() => null);
      if (signal.aborted) return;
      // The end of the log then loads the rest, or offers to.
      if (!more) break;
      addPage(more);
    }
    loadingMore = false;
    totals = summarizeMonths(monthTotals?.months ?? []);
    records = profileRecords;
    const scrolled = scrollY !== startY;
    loading = false;
    if (!saved || !activities.length) return;
    await tick();
    // A log that is shorter now goes to its end.
    if (!scrolled) scrollTo({ top: saved.scrollY, behavior: "instant" });
    saved = undefined;
  }

  async function loadMore() {
    if (!profile || !nextCursor || loadingMore) return;
    loadingMore = true;
    moreError = "";
    try {
      addPage(await loadActivities(profile.user.id, nextCursor));
    } catch {
      moreError = t("profile_load_failed");
    } finally {
      loadingMore = false;
    }
  }

  async function follow() {
    if (!profile || updating) return;
    updating = true;
    try {
      const { id: personId } = profile.user;
      const options = getSdkRequestOptions();
      if (profile.relation.following) {
        await runRequest(socialControllerUnfollow({ id: personId }, options));
        profile.relation = { ...profile.relation, following: false };
      } else if (profile.relation.outgoingRequest) {
        await runRequest(socialControllerCancel({ id: personId }, options));
        profile.relation = { ...profile.relation, outgoingRequest: false };
      } else {
        await runRequest(socialControllerSend({ id: personId }, options));
        profile.relation = { ...profile.relation, outgoingRequest: true };
      }
    } catch {
      error = t("could_not_update_follow_request");
    } finally {
      updating = false;
    }
  }

  async function toggleBlock() {
    if (!profile || updating) return;
    updating = true;
    try {
      const { id: personId } = profile.user;
      const options = getSdkRequestOptions();
      if (profile.relation.blockedByViewer) {
        await runRequest(socialControllerUnblock({ id: personId }, options));
        profile.relation = { ...profile.relation, blockedByViewer: false };
      } else {
        await runRequest(socialControllerBlock({ id: personId }, options));
        profile.relation = {
          ...profile.relation,
          following: false,
          outgoingRequest: false,
          blockedByViewer: true,
        };
        activities = [];
        totals = new Map();
        records = null;
      }
    } catch {
      error = t("could_not_update_block");
    } finally {
      updating = false;
    }
  }

  $effect(() => {
    const left = new AbortController();
    const answers = given?.id === id ? given : null;
    given = null;
    untrack(
      () =>
        void (answers ? loadRest(answers, left.signal) : load(id, left.signal)),
    );
    return () => left.abort();
  });

  // Load the next page as the end of the log scrolls into view; the button stays for keyboards and failures.
  $effect(() => {
    if (!sentinel || !nextCursor) return;
    return onNearEnd(sentinel, () => void loadMore());
  });
</script>

<svelte:head
  ><title
    >{profile
      ? `${own ? t("you") : userDisplayName(profile.user)} · Kondis`
      : `${t("profile")} · Kondis`}</title
  ></svelte:head
>

{#snippet emptyState(title: string, description: string, locked = false)}
  <LayerCard>
    <Empty {title} {description}>
      {#snippet icon()}
        {#if locked}<Lock size={28} strokeWidth={1.5} />{:else}<ActivityIcon
            size={28}
            strokeWidth={1.5}
          />{/if}
      {/snippet}
    </Empty>
  </LayerCard>
{/snippet}

<div class="mx-auto w-full max-w-4xl px-4 py-8 md:px-8 md:py-10">
  {#if loading && !profile}
    <p class="flex items-center gap-2 text-base text-kumo-subtle">
      <Loader size="sm" />
      {t("loading_profile")}
    </p>
  {:else if !profile}
    <h1 class="mb-6 text-3xl font-semibold">{t("profile_unavailable")}</h1>
    <p class="text-base text-kumo-subtle">{error || t("person_not_found")}</p>
  {:else}
    <header class="flex flex-wrap items-center gap-x-5 gap-y-4 pb-8">
      <UserAvatar
        name={userDisplayName(profile.user)}
        src={profile.user.avatarUrl}
        size={64}
      />
      <div class="grid min-w-0 flex-1 gap-1">
        <p class="text-base text-kumo-subtle">
          {own ? t("your_profile") : t("athlete")}
        </p>
        <h1 class="text-3xl font-semibold text-balance">
          {userDisplayName(profile.user)}
        </h1>
      </div>
      {#if !own}
        <div class="flex flex-wrap gap-2">
          <Button
            variant={profile.relation.following ||
            profile.relation.outgoingRequest
              ? "secondary"
              : "primary"}
            icon={profile.relation.following
              ? UserMinus
              : profile.relation.outgoingRequest
                ? undefined
                : UserPlus}
            disabled={updating || profile.relation.blockedViewer}
            onclick={follow}
            >{profile.relation.following
              ? t("unfollow")
              : profile.relation.outgoingRequest
                ? t("cancel_request")
                : t("follow")}</Button
          >
          <Button
            variant="ghost"
            icon={Flag}
            disabled={updating}
            onclick={toggleBlock}
            >{profile.relation.blockedByViewer
              ? t("unblock")
              : t("block")}</Button
          >
        </div>
      {/if}
    </header>

    {#if error}<Banner class="mb-6" variant="error" text={error} />{/if}

    {#if !own && profile.relation.blockedByViewer}
      {@render emptyState(
        t("you_blocked_this_person"),
        t("unblock_to_see_activities"),
        true,
      )}
    {:else if !visible}
      {@render emptyState(
        t("follow_to_see_activities"),
        t("follow_to_see_activities_description"),
        true,
      )}
    {:else if loading}
      <p class="flex items-center gap-2 text-base text-kumo-subtle">
        <Loader size="sm" />
        {t("loading_profile")}
      </p>
    {:else}
      <div class="grid gap-10">
        {#if records}
          <ProfileRecords {records} {own} {unitSystem} />
        {/if}
        {#if activities.length === 0}
          {@render emptyState(
            t("no_activities"),
            own ? t("your_activities_description") : t("athlete_no_activity"),
          )}
        {:else}
          {#key timeZone}
            <ActivityLog
              activities={activities.slice(0, rows)}
              {totals}
              {activityTypes}
              {unitSystem}
              {timeZone}
            />
          {/key}
          {#if nextCursor && rows === Infinity}
            <div class="grid justify-items-center gap-2" bind:this={sentinel}>
              {#if moreError}<p class="text-kumo-danger" role="alert">
                  {moreError}
                </p>{/if}
              <Button
                variant="secondary"
                loading={loadingMore}
                onclick={loadMore}>{t("load_more")}</Button
              >
            </div>
          {/if}
        {/if}
      </div>
    {/if}
  {/if}
</div>
