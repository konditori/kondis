<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import type * as Micro from "effect/Micro";

  import { Bell } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Loader } from "kumo-svelte/components/loader";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import {
    getSdkRequestOptions,
    socialControllerMarkNotificationsRead,
    socialControllerNotifications,
  } from "#lib/api.ts";
  import { afterHydration, FIRST_ROWS } from "#lib/first-answer.ts";
  import { relativeTime } from "#lib/format.ts";
  import { notificationSummary } from "#lib/notifications.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { onMount, untrack } from "svelte";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { t } from "#lib/i18n.ts";

  type NotificationList = Micro.Micro.Success<
    ReturnType<typeof socialControllerNotifications>
  >;

  let { data } = $props();
  /** The list a new document came with. */
  const first = untrack(() => data.first as NotificationList | null);

  let notifications = $state.raw(first?.notifications ?? []);
  let rows = $state(first ? FIRST_ROWS : Infinity);
  let loading = $state(!first);
  let error = $state("");

  async function loadNotifications() {
    try {
      const result = await runRequest(
        socialControllerNotifications({ limit: 50 }, getSdkRequestOptions()),
      );
      notifications = result.notifications;
      error = "";
      void markRead(result);
    } catch {
      if (loading) error = t("error_generic");
    } finally {
      loading = false;
    }
  }

  /** Only for a list that is on the screen, so never from a load. */
  async function markRead({ unreadCount }: NotificationList) {
    if (unreadCount === 0) return;
    try {
      await runRequest(
        socialControllerMarkNotificationsRead(getSdkRequestOptions()),
      );
    } catch {
      // The list is still good when this fails. The next visit tries again.
    }
  }

  onMount(() => {
    if (first) void markRead(first);
    else void loadNotifications();
    void afterHydration().then(() => (rows = Infinity));
    return subscribeToActivityEvents(
      data.eventsUrl,
      () => {},
      (missedEvents) => {
        if (missedEvents) void loadNotifications();
      },
      {
        // Its own marking them as read comes back too, and would take away which ones are new.
        onNotification: ({ type }) => {
          if (type === "notification.created") void loadNotifications();
        },
      },
    );
  });
</script>

<svelte:head><title>{t("notifications")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("notifications")}
    description={t("see_latest_reactions")}
  />

  {#if loading}
    <p class="flex items-center gap-2 text-base text-kumo-subtle">
      <Loader size="sm" />
      {t("loading")}
    </p>
  {:else if error}
    <Banner variant="error" text={error} />
  {:else if notifications.length === 0}
    <LayerCard>
      <Empty
        title={t("no_notifications_yet")}
        description={t("no_notifications_description")}
      >
        {#snippet icon()}<Bell size={28} strokeWidth={1.5} />{/snippet}
      </Empty>
    </LayerCard>
  {:else}
    <LayerCard
      as="section"
      class="divide-y divide-kumo-hairline"
      aria-label={t("notifications")}
    >
      {#each notifications.slice(0, rows) as notification (notification.id)}
        <a
          class="flex items-center gap-3 px-4 py-3 hover:bg-kumo-tint"
          href={notification.activityId
            ? `/activities/${notification.activityId}`
            : notification.type === "follow_request"
              ? "/people"
              : "/notifications"}
        >
          <UserAvatar
            name={userDisplayName(notification.actor)}
            src={notification.actor.avatarUrl}
            size={40}
          />
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span
              class={[
                "text-base text-kumo-default",
                !notification.readAt && "font-medium",
              ]}>{notificationSummary(notification)}</span
            >
            <time
              class="text-base text-kumo-subtle"
              datetime={notification.createdAt}
              >{relativeTime(notification.createdAt)}</time
            >
          </span>
          {#if !notification.readAt}<span
              class="size-2 shrink-0 rounded-full bg-signal"
              aria-hidden="true"
            ></span>{/if}
        </a>
      {/each}
    </LayerCard>
  {/if}
</div>
