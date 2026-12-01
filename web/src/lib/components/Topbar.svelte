<script lang="ts">
  import { runRequest } from "$lib/effect";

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
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import ThemePicker from "../../../../packages/theme/ThemePicker.svelte";
  import UserAvatar from "$lib/components/UserAvatar.svelte";
  import {
    getSdkRequestOptions,
    socialControllerMarkNotificationsRead,
    socialControllerNotifications,
  } from "$lib/api";
  import { relativeTime } from "$lib/format";
  import {
    notificationBadgeLabel,
    notificationSummary,
  } from "$lib/notifications";
  import { userDisplayName } from "$lib/user-name";
  import { subscribeToActivityEvents } from "$lib/realtime";
  import { t } from "$lib/i18n";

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
  let menu: HTMLDetailsElement;
  let plusMenu: HTMLDetailsElement;
  let notificationMenu: HTMLDetailsElement;
  let menuOpen = $state(false);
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

  function closeMenu() {
    if (menu) menu.open = false;
    menuOpen = false;
  }

  function closePlusMenu() {
    if (plusMenu) plusMenu.open = false;
    plusMenuOpen = false;
  }

  function closeNotifications() {
    if (notificationMenu) notificationMenu.open = false;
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

  function handleNotificationsToggle() {
    if (notificationsOpen) void loadNotifications();
  }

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
      !target.closest(".search-toggle")
    )
      searchOpen = false;
    if (menu?.open && !menu.contains(event.target as Node)) closeMenu();
    if (plusMenu?.open && !plusMenu.contains(event.target as Node))
      closePlusMenu();
    if (
      notificationMenu?.open &&
      !notificationMenu.contains(event.target as Node)
    )
      closeNotifications();
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    if (menu?.open) {
      closeMenu();
      menu.querySelector("summary")?.focus();
    }
    if (plusMenu?.open) {
      closePlusMenu();
      plusMenu.querySelector("summary")?.focus();
    }
    if (notificationMenu?.open) {
      closeNotifications();
      notificationMenu.querySelector("summary")?.focus();
    }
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
      void goto("/", { replaceState: true }).then(() => {
        searchOpen = true;
        requestAnimationFrame(() => searchInput?.focus());
      });
    } else {
      requestAnimationFrame(() => searchInput?.focus());
    }
  }
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} />

<header class="topbar">
  {#if searchOpen}
    <form
      bind:this={searchForm}
      class="top-search"
      action="/"
      method="GET"
      role="search"
      onsubmit={(event) => {
        event.preventDefault();
        updateSearch();
      }}
    >
      <Search size={18} />
      <input
        bind:this={searchInput}
        bind:value={search}
        name="search"
        placeholder={t("search_activities")}
        aria-label={t("search_activities")}
        oninput={updateSearch}
      />
      {#if search}
        <button
          class="top-search-clear"
          type="button"
          aria-label={t("clear_search")}
          title={t("clear_search")}
          onclick={clearSearch}
        >
          <X size={17} />
        </button>
      {/if}
    </form>
  {:else}
    <button
      class="search-toggle"
      type="button"
      aria-label={t("search_activities")}
      onclick={openSearch}
    >
      <Search size={21} />
    </button>
  {/if}

  <ThemePicker
    class="top-appearance"
    label={t("appearance")}
    system={t("theme_system")}
    light={t("theme_light")}
    dark={t("theme_dark")}
  />

  <details
    bind:this={notificationMenu}
    bind:open={notificationsOpen}
    class="notification-menu"
    ontoggle={handleNotificationsToggle}
  >
    <summary aria-label={t("open_notifications")}>
      <Bell size={20} />
      {#if notificationBadgeLabel(notificationCount)}
        <span class="notification-badge"
          >{notificationBadgeLabel(notificationCount)}</span
        >
      {/if}
    </summary>
    <div class="notification-popover">
      <div class="notification-popover-heading">
        <strong>{t("notifications")}</strong>
        <a href="/notifications" onclick={viewAllNotifications}
          >{t("view_all")}</a
        >
      </div>
      {#if notificationsLoading}
        <p class="notification-empty">{t("loading")}</p>
      {:else if notifications?.length}
        <div class="notification-list">
          {#each notifications as notification}
            <a
              class:notification-unread={!notification.readAt}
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
                size={30}
              />
              <span>
                <strong>{notificationSummary(notification)}</strong>
                <small>{relativeTime(notification.createdAt)}</small>
              </span>
            </a>
          {/each}
        </div>
      {:else}
        <p class="notification-empty">{t("no_notifications_yet")}</p>
      {/if}
    </div>
  </details>

  <details bind:this={plusMenu} bind:open={plusMenuOpen} class="plus-menu">
    <summary aria-label={t("add_activity")}><Plus size={20} /></summary>
    <div class="plus-menu-popover">
      <button
        type="button"
        onclick={() => {
          closePlusMenu();
          onUpload();
        }}
      >
        <FileUp size={19} />
        {t("upload_activity")}
      </button>
      <button type="button" onclick={closePlusMenu}>
        <ClipboardPenLine size={19} />
        {t("add_manual_entry")}
      </button>
    </div>
  </details>

  <details bind:this={menu} bind:open={menuOpen} class="user-menu">
    <summary aria-label={t("open_account_menu")}>
      <UserAvatar name={accountName} src={user?.avatarUrl} size={42} />
    </summary>
    <div class="user-menu-popover">
      <div class="user-menu-identity">
        <strong>{accountName}</strong>
        {#if user?.email}<small>{user.email}</small>{/if}
      </div>
      <a href="/settings" onclick={closeMenu}
        ><Settings size={17} /> {t("settings")}</a
      >
      <form method="POST" action="/logout">
        <button type="submit"><LogOut size={17} /> {t("log_out")}</button>
      </form>
    </div>
  </details>
</header>
