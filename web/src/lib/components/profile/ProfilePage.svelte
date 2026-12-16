<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import type * as Effect from "effect/Effect";

  import type { ProfileRecordsDtoOutput } from "@kondis/sdk";
  import {
    Activity as ActivityIcon,
    Flag,
    Lock,
    Settings,
    UserMinus,
    UserPlus,
  } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button, LinkButton } from "kumo-svelte/components/button";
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
  }: {
    id: string;
    viewerId?: string;
    activityTypes: ActivityTypeSettingsOutput[];
    unitSystem: UnitSystem;
  } = $props();

  type Person = Effect.Effect.Success<
    ReturnType<typeof socialControllerPerson>
  >;
  const PAGE_SIZE = 50;
  // Activities saved without a UTC offset are read in the viewer's zone, here and in the month totals.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  let profile = $state<Person | null>(null);
  let activities = $state<Activity[]>([]);
  let nextCursor = $state<string | null>(null);
  let totals = $state<Map<string, MonthSummary>>(new Map());
  let records = $state<ProfileRecordsDtoOutput | null>(null);
  let loading = $state(true);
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

  async function load(personId: string) {
    loading = true;
    error = "";
    activities = [];
    nextCursor = null;
    totals = new Map();
    records = null;
    const options = getSdkRequestOptions();
    try {
      profile = await runRequest(
        socialControllerPerson({ id: personId }, options),
      );
    } catch {
      profile = null;
      error = t("profile_unavailable");
      loading = false;
      return;
    }
    if (visible) {
      // The log, its month totals and the records load together; a failed records call only hides that row.
      const [page, monthTotals, profileRecords] = await Promise.all([
        runRequest(
          socialControllerActivities(
            { id: personId, limit: PAGE_SIZE },
            options,
          ),
        ).catch(() => null),
        runRequest(
          socialControllerActivityTotals({ id: personId, timeZone }, options),
        ).catch(() => null),
        runRequest(socialControllerRecords({ id: personId }, options)).catch(
          () => null,
        ),
      ]);
      if (page) {
        const typed = page as unknown as ActivityPage;
        activities = typed.activities;
        nextCursor = typed.nextCursor;
      } else {
        error = t("profile_unavailable");
      }
      if (monthTotals) totals = summarizeMonths(monthTotals.months);
      records = profileRecords;
    }
    loading = false;
  }

  async function loadMore() {
    if (!profile || !nextCursor || loadingMore) return;
    loadingMore = true;
    moreError = "";
    try {
      const page = (await runRequest(
        socialControllerActivities(
          { id: profile.user.id, cursor: nextCursor, limit: PAGE_SIZE },
          getSdkRequestOptions(),
        ),
      )) as unknown as ActivityPage;
      const seen = new Set(activities.map((activity) => activity.id));
      activities = [
        ...activities,
        ...page.activities.filter((activity) => !seen.has(activity.id)),
      ];
      nextCursor = page.nextCursor;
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
    void load(id);
  });

  // Load the next page as the end of the log scrolls into view; the button stays for keyboards and failures.
  $effect(() => {
    if (!sentinel || !nextCursor) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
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
      {#if own}
        <LinkButton
          href="/settings"
          variant="ghost"
          icon={Settings}
          aria-label={t("settings")}>{t("settings")}</LinkButton
        >
      {:else}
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
          <ActivityLog
            {activities}
            {totals}
            {activityTypes}
            {unitSystem}
            {timeZone}
          />
          {#if nextCursor}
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
