<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import type * as Effect from "effect/Effect";

  import { page } from "$app/state";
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
  import ActivityCard from "#lib/components/ActivityCard.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import {
    getSdkRequestOptions,
    socialControllerActivities,
    socialControllerBlock,
    socialControllerCancel,
    socialControllerPerson,
    socialControllerSend,
    socialControllerUnblock,
    socialControllerUnfollow,
  } from "#lib/api.ts";
  import type { Activity, ActivityPage } from "#lib/types.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  type Person = Effect.Effect.Success<
    ReturnType<typeof socialControllerPerson>
  >;
  let profile = $state<Person | null>(null);
  let activities = $state<Activity[]>([]);
  let loading = $state(true);
  let error = $state("");
  let updating = $state(false);
  const isOwnProfile = $derived(
    profile !== null && data.user?.id === profile.user.id,
  );

  async function load() {
    loading = true;
    error = "";
    try {
      const id = page.params.id;
      if (!id) throw new Error("Profile id was missing");
      const [person, activityPage] = await Promise.all([
        runRequest(socialControllerPerson({ id }, getSdkRequestOptions())),
        runRequest(socialControllerActivities({ id }, getSdkRequestOptions())),
      ]);
      profile = person;
      activities = (activityPage as unknown as ActivityPage).activities;
    } catch {
      profile = null;
      activities = [];
      error = t("profile_unavailable");
    } finally {
      loading = false;
    }
  }

  async function follow() {
    if (!profile || updating) return;
    updating = true;
    try {
      const { id } = profile.user;
      if (profile.relation.following) {
        await runRequest(
          socialControllerUnfollow({ id }, getSdkRequestOptions()),
        );
        profile.relation = { ...profile.relation, following: false };
      } else if (profile.relation.outgoingRequest) {
        await runRequest(
          socialControllerCancel({ id }, getSdkRequestOptions()),
        );
        profile.relation = { ...profile.relation, outgoingRequest: false };
      } else {
        await runRequest(socialControllerSend({ id }, getSdkRequestOptions()));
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
      const { id } = profile.user;
      if (profile.relation.blockedByViewer) {
        await runRequest(
          socialControllerUnblock({ id }, getSdkRequestOptions()),
        );
        profile.relation = { ...profile.relation, blockedByViewer: false };
      } else {
        await runRequest(socialControllerBlock({ id }, getSdkRequestOptions()));
        profile.relation = {
          ...profile.relation,
          following: false,
          outgoingRequest: false,
          blockedByViewer: true,
        };
        activities = [];
      }
    } catch {
      error = t("could_not_update_block");
    } finally {
      updating = false;
    }
  }

  $effect(() => {
    void load();
  });
</script>

<svelte:head
  ><title
    >{profile
      ? `${userDisplayName(profile.user)} · Kondis`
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

{#snippet activityList(label: string)}
  <section class="grid gap-4" aria-label={label}>
    {#each activities as activity (activity.id)}
      <ActivityCard
        {activity}
        activityTypes={data.activityTypes}
        unitSystem={data.unitSystem}
        viewerId={data.user?.id}
      />
    {/each}
  </section>
{/snippet}

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  {#if loading}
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
        size={80}
      />
      <div class="grid min-w-0 flex-1 gap-1">
        <p class="text-base text-kumo-subtle">
          {isOwnProfile ? t("your_profile") : t("athlete")}
        </p>
        <h1 class="text-3xl font-semibold text-balance">
          {userDisplayName(profile.user)}
        </h1>
      </div>
      {#if !isOwnProfile}<div class="flex flex-wrap gap-2">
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
        </div>{/if}
    </header>
    {#if error}<Banner class="mb-6" variant="error" text={error} />{/if}
    {#if isOwnProfile}
      {#if activities.length === 0}
        {@render emptyState(
          t("no_activities"),
          t("your_activities_description"),
        )}
      {:else}
        {@render activityList(t("your_activities"))}
      {/if}
    {:else if profile.relation.blockedByViewer}
      {@render emptyState(
        t("you_blocked_this_person"),
        t("unblock_to_see_activities"),
        true,
      )}
    {:else if !profile.relation.following}
      {@render emptyState(
        t("follow_to_see_activities"),
        t("follow_to_see_activities_description"),
        true,
      )}
    {:else if activities.length === 0}
      {@render emptyState(t("no_activities"), t("athlete_no_activity"))}
    {:else}
      {@render activityList(`${userDisplayName(profile.user)}'s activities`)}
    {/if}
  {/if}
</div>
