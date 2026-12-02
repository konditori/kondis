<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import {
    ClipboardPenLine,
    Bell,
    FileUp,
    LogOut,
    Plus,
    Search,
    Settings,
    X,
  } from "@lucide/svelte";
  import { goto } from "$app/navigation";
  import { Button } from "kumo-svelte/components/button";
  import { DropdownMenu } from "kumo-svelte/components/dropdown-menu";
  import { Popover } from "kumo-svelte/components/popover";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import ThemePicker from "../../../../packages/theme/ThemePicker.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import {
    getSdkRequestOptions,
    socialControllerMarkNotificationsRead,
    socialControllerNotifications,
  } from "#lib/api.ts";
  import { relativeTime } from "#lib/format.ts";
  import {
    notificationBadgeLabel,
    notificationSummary,
  } from "#lib/notifications.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { t } from "#lib/i18n.ts";

  let {
    user,
    eventsUrl,
    onUpload,
  }: {
    user?: {
      firstName: string;
      lastName: string;
      email: string;
      avatarUrl?: string | null;
    };
    eventsUrl: string;
    onUpload: () => void;
  } = $props();
  let search = $state("");
  let searchOpen = $state(false);
  let searchInput = $state<HTMLInputElement>();
  let searchForm = $state<HTMLFormElement>();
  let menuOpen = $state(false);
  let logoutForm = $state<HTMLFormElement>();
  let plusMenuOpen = $state(false);
  let notificationsOpen = $state(false);
  let notificationsLoading = $state(false);
  let notificationsReloadPending = $state(false);
  let notificationCount = $state(0);
  let notifications = $state<
    | {
        id: string;
        type: "activity_like" | "activity_comment" | "follow_request";
        createdAt: string;
        activityId: string | null;
        activityName: string | null;
        readAt: string | null;
        actor: {
          id: string;
          firstName: string;
          lastName: string;
          avatarUrl: string | null;
        };
      }[]
    | null
  >(null);
  const accountName = $derived.by(() => {
    const name = user ? userDisplayName(user) : "";
    const email = user?.email?.trim();
    if (name && (!email || name.toLowerCase() !== email.toLowerCase()))
      return name;
    const localPart = email?.split("@", 1)[0];
    if (localPart)
      return localPart
        .replace(/[._-]+/g, " ")
        .replace(/\b\w/g, (character) => character.toUpperCase());
    return t("account");
  });
  const initial = $derived(accountName.slice(0, 1).toUpperCase());

  $effect(() => {
    const initialSearch = page.url.searchParams.get("search") ?? "";
    search = initialSearch;
    if (initialSearch.length > 0) searchOpen = true;
  });

  $effect(() => {
    const clear = () => {
      search = "";
      searchOpen = false;
    };
    window.addEventListener("kondis:clear-search", clear);
    return () => window.removeEventListener("kondis:clear-search", clear);
  });

  function closeNotifications() {
    notificationsOpen = false;
  }

  async function markNotificationRead() {
    if (notificationCount === 0) return;
    notificationCount = 0;
    const readAt = new Date().toISOString();
    notifications =
      notifications?.map((notification) => ({ ...notification, readAt })) ??
      null;
    await runRequest(
      socialControllerMarkNotificationsRead(getSdkRequestOptions()),
    );
  }

  async function viewAllNotifications(event: MouseEvent) {
    event.preventDefault();
    await markNotificationRead();
    closeNotifications();
    await goto("/notifications");
  }

  async function loadNotifications() {
    if (notificationsLoading) {
      notificationsReloadPending = true;
      return;
    }
    notificationsLoading = true;
    try {
      const result = await runRequest(
        socialControllerNotifications({ limit: 21 }, getSdkRequestOptions()),
      );
      notifications = result.notifications.slice(0, 5);
      notificationCount =
        typeof result.unreadCount === "number" &&
        Number.isFinite(result.unreadCount) &&
        result.unreadCount > 0
          ? result.unreadCount
          : 0;
    } finally {
      notificationsLoading = false;
      if (notificationsReloadPending) {
        notificationsReloadPending = false;
        void loadNotifications();
      }
    }
  }

  $effect(() => {
    if (notificationsOpen) void loadNotifications();
  });

  onMount(() => {
    void loadNotifications();
    const unsubscribe = subscribeToActivityEvents(
      eventsUrl,
      () => {},
      () => void loadNotifications(),
      { onNotification: () => void loadNotifications() },
    );
    return () => unsubscribe();
  });

  function handleWindowClick(event: MouseEvent) {
    const target = event.target as Element;
    if (
      searchOpen &&
      searchForm &&
      !searchForm.contains(target) &&
      !target.closest("[data-search-toggle]")
    )
      searchOpen = false;
  }

  function openSearch() {
    searchOpen = true;
    requestAnimationFrame(() => searchInput?.focus());
  }

  function updateSearch() {
    window.dispatchEvent(new CustomEvent("kondis:search", { detail: search }));
  }

  function clearSearch() {
    search = "";
    window.dispatchEvent(new CustomEvent("kondis:search", { detail: "" }));
    if (page.url.search) {
      void goto("/", { replace: true }).then(() => {
        searchOpen = true;
        requestAnimationFrame(() => searchInput?.focus());
      });
    } else {
      requestAnimationFrame(() => searchInput?.focus());
    }
  }
</script>

<svelte:window onclick={handleWindowClick} />

{#snippet iconButton(
  props: Record<string, unknown>,
  label: string,
  Icon: typeof Bell,
  badge?: string,
)}
  <button
    {...props}
    type="button"
    class="relative grid size-9 place-items-center rounded-lg text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default data-[state=open]:bg-kumo-tint data-[state=open]:text-kumo-default"
    aria-label={label}
  >
    <Icon size={19} strokeWidth={1.75} />
    {#if badge}
      <span
        class="absolute -top-0.5 -right-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-kumo-brand px-1 text-[11px] font-semibold leading-none text-white ring-2 ring-kumo-canvas"
        >{badge}</span
      >
    {/if}
  </button>
{/snippet}

<header
  class="fixed top-1 right-0 left-0 z-20 flex h-16 items-center gap-2 border-b border-kumo-line bg-kumo-canvas/90 px-4 backdrop-blur-md md:left-60 md:px-8"
>
  {#if searchOpen}
    <form
      bind:this={searchForm}
      class="relative min-w-0 flex-1 md:max-w-md"
      action="/"
      method="GET"
      role="search"
      onsubmit={(event) => {
        event.preventDefault();
        updateSearch();
      }}
    >
      <Search
        class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-kumo-subtle"
        size={16}
      />
      <input
        bind:this={searchInput}
        bind:value={search}
        class="h-9 w-full rounded-lg bg-kumo-base pr-9 pl-9 text-base text-kumo-default ring ring-kumo-line outline-none placeholder:text-kumo-placeholder focus:ring-2 focus:ring-kumo-focus"
        name="search"
        placeholder={t("search_activities")}
        aria-label={t("search_activities")}
        oninput={updateSearch}
      />
      {#if search}
        <button
          class="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default"
          type="button"
          aria-label={t("clear_search")}
          title={t("clear_search")}
          onclick={clearSearch}
        >
          <X size={15} />
        </button>
      {/if}
    </form>
  {:else}
    <button
      class="grid size-9 place-items-center rounded-lg text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default"
      type="button"
      data-search-toggle
      aria-label={t("search_activities")}
      onclick={openSearch}
    >
      <Search size={19} strokeWidth={1.75} />
    </button>
  {/if}

  <div class="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
    <ThemePicker
      class="max-sm:[&_svg]:hidden"
      label={t("appearance")}
      system={t("theme_system")}
      light={t("theme_light")}
      dark={t("theme_dark")}
    />

    <Popover
      bind:open={notificationsOpen}
      side="bottom"
      align="end"
      sideOffset={6}
      class="w-[min(22rem,calc(100vw-2rem))] gap-0 p-0"
    >
      {#snippet trigger(props)}
        {@render iconButton(
          props,
          t("open_notifications"),
          Bell,
          notificationBadgeLabel(notificationCount) || undefined,
        )}
      {/snippet}
      <div
        class="flex items-center justify-between gap-4 border-b border-kumo-hairline px-4 py-3"
      >
        <h2 class="text-base font-semibold">{t("notifications")}</h2>
        <a
          class="text-base font-medium text-kumo-link hover:underline"
          href="/notifications"
          onclick={viewAllNotifications}>{t("view_all")}</a
        >
      </div>
      {#if notificationsLoading && !notifications}
        <p class="px-4 py-6 text-base text-kumo-subtle">{t("loading")}</p>
      {:else if notifications?.length}
        <div class="grid p-1.5">
          {#each notifications as notification (notification.id)}
            <a
              class="flex items-start gap-3 rounded-md px-2.5 py-2 hover:bg-kumo-tint"
              href={notification.activityId
                ? `/activities/${notification.activityId}`
                : notification.type === "follow_request"
                  ? "/people"
                  : "/notifications"}
              onclick={() => {
                void markNotificationRead();
                closeNotifications();
              }}
            >
              <UserAvatar
                name={userDisplayName(notification.actor)}
                src={notification.actor.avatarUrl}
                size={32}
              />
              <span class="grid min-w-0 flex-1 gap-0.5">
                <span
                  class="text-base text-kumo-default"
                  class:font-medium={!notification.readAt}
                  >{notificationSummary(notification)}</span
                >
                <span class="text-base text-kumo-subtle"
                  >{relativeTime(notification.createdAt)}</span
                >
              </span>
              {#if !notification.readAt}
                <span
                  class="mt-2 size-2 shrink-0 rounded-full bg-signal"
                  aria-hidden="true"
                ></span>
              {/if}
            </a>
          {/each}
        </div>
      {:else}
        <p class="px-4 py-6 text-base text-kumo-subtle">
          {t("no_notifications_yet")}
        </p>
      {/if}
    </Popover>

    <DropdownMenu bind:open={plusMenuOpen}>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="grid size-9 place-items-center rounded-lg bg-signal text-on-signal shadow-xs ring ring-black/10 hover:bg-[var(--accent-hover)] data-[state=open]:bg-[var(--accent-hover)]"
            aria-label={t("add_activity")}
          >
            <Plus size={20} strokeWidth={2.25} />
          </button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="bottom" align="end" class="min-w-52">
        <DropdownMenu.Item icon={FileUp} onSelect={onUpload}
          >{t("upload_activity")}</DropdownMenu.Item
        >
        <DropdownMenu.Item icon={ClipboardPenLine}
          >{t("add_manual_entry")}</DropdownMenu.Item
        >
      </DropdownMenu.Content>
    </DropdownMenu>

    <DropdownMenu bind:open={menuOpen}>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="ml-1 rounded-full ring-offset-2 ring-offset-kumo-canvas hover:ring-2 hover:ring-kumo-line data-[state=open]:ring-2 data-[state=open]:ring-kumo-line"
            aria-label={t("open_account_menu")}
          >
            <UserAvatar name={accountName} src={user?.avatarUrl} size={36} />
          </button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="bottom" align="end" class="min-w-60">
        <div class="grid gap-0.5 px-2 pt-1.5 pb-2.5">
          <span class="text-base font-medium">{accountName}</span>
          {#if user?.email}<span class="truncate text-base text-kumo-subtle"
              >{user.email}</span
            >{/if}
        </div>
        <DropdownMenu.Separator />
        <DropdownMenu.Item icon={Settings} href="/settings"
          >{t("settings")}</DropdownMenu.Item
        >
        <DropdownMenu.Item
          icon={LogOut}
          onSelect={() => logoutForm?.requestSubmit()}
          >{t("log_out")}</DropdownMenu.Item
        >
      </DropdownMenu.Content>
    </DropdownMenu>
    <form bind:this={logoutForm} method="POST" action="/logout" hidden></form>
  </div>
</header>
