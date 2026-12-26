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
    ShieldCheck,
    X,
  } from "@lucide/svelte";
  import { Role } from "@kondis/sdk";
  import { goto } from "$app/navigation";
  import { Button } from "kumo-svelte/components/button";
  import { DropdownMenu } from "kumo-svelte/components/dropdown-menu";
  import { InputGroup } from "kumo-svelte/components/input-group";
  import { Popover } from "kumo-svelte/components/popover";
  import { page } from "$app/state";
  import { onMount, untrack } from "svelte";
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
      role?: Role;
      avatarUrl?: string | null;
    };
    eventsUrl: string;
    onUpload: () => void;
  } = $props();
  let search = $state("");
  let searchOpen = $state(false);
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
    const loaded = page.url;
    // The feed changes ?search= in place while the user types. Only a navigation may fill the field.
    const url = untrack(() => page.shallow?.url) ?? loaded;
    const initialSearch = url.searchParams.get("search") ?? "";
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
    try {
      await runRequest(
        socialControllerMarkNotificationsRead(getSdkRequestOptions()),
      );
    } catch {
      // They stay unread, and the next click tries again.
      return;
    }
    notificationCount = 0;
    const readAt = new Date().toISOString();
    notifications =
      notifications?.map((notification) => ({ ...notification, readAt })) ??
      null;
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
    } catch {
      // Opening the popover, a reconnect or the next event tries again.
    } finally {
      notificationsLoading = false;
      if (notificationsReloadPending) {
        notificationsReloadPending = false;
        void loadNotifications();
      }
    }
  }

  $effect(() => {
    // Only opening loads the list. A load reads and writes its own state, so without this it would start itself again.
    if (notificationsOpen) untrack(() => void loadNotifications());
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
    // The path is fixed at dispatch, so a click on the clear button still
    // counts as inside the form after the button leaves the DOM.
    if (
      searchOpen &&
      searchForm &&
      !event.composedPath().includes(searchForm) &&
      !target.closest("[data-search-toggle]")
    )
      searchOpen = false;
  }

  function focusSearch() {
    searchForm?.querySelector("input")?.focus();
  }

  function openSearch() {
    searchOpen = true;
    requestAnimationFrame(focusSearch);
  }

  function updateSearch() {
    window.dispatchEvent(new CustomEvent("kondis:search", { detail: search }));
  }

  function submitSearch(event: SubmitEvent) {
    event.preventDefault();
    // Only the feed searches while the user types.
    if (page.url.pathname === "/") updateSearch();
    else if (search.trim())
      void goto(`/?search=${encodeURIComponent(search.trim())}`);
  }

  function clearSearch() {
    search = "";
    window.dispatchEvent(new CustomEvent("kondis:search", { detail: "" }));
    if (page.url.searchParams.has("search")) {
      void goto("/", { replace: true }).then(() => {
        searchOpen = true;
        requestAnimationFrame(focusSearch);
      });
    } else {
      requestAnimationFrame(focusSearch);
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
  <Button
    {...props}
    variant="ghost"
    shape="square"
    class="relative text-kumo-subtle hover:text-kumo-default data-[state=open]:bg-kumo-tint data-[state=open]:text-kumo-default"
    aria-label={label}
  >
    <Icon class="size-[19px]" strokeWidth={1.75} />
    {#if badge}
      <span
        class="absolute -top-0.5 -right-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-kumo-brand px-1 text-[11px] font-semibold leading-none text-white ring-2 ring-kumo-canvas"
        >{badge}</span
      >
    {/if}
  </Button>
{/snippet}

<header
  class="fixed top-0 right-0 left-0 z-20 flex h-16 items-center gap-2 border-b border-kumo-line bg-kumo-canvas/90 px-4 backdrop-blur-md md:left-60 md:px-8"
>
  {#if searchOpen}
    <form
      bind:this={searchForm}
      class="relative min-w-0 flex-1 md:max-w-md"
      action="/"
      method="GET"
      role="search"
      onsubmit={submitSearch}
    >
      <InputGroup class="bg-kumo-base">
        <InputGroup.Addon><Search /></InputGroup.Addon>
        <InputGroup.Input
          bind:value={search}
          name="search"
          placeholder={t("search_activities")}
          aria-label={t("search_activities")}
          oninput={updateSearch}
        />
        {#if search}
          <InputGroup.Addon align="end" containsButton>
            <InputGroup.Button
              shape="square"
              icon={X}
              aria-label={t("clear_search")}
              onclick={clearSearch}
            />
          </InputGroup.Addon>
        {/if}
      </InputGroup>
    </form>
  {:else}
    <Button
      variant="ghost"
      shape="square"
      class="text-kumo-subtle hover:text-kumo-default"
      data-search-toggle
      aria-label={t("search_activities")}
      onclick={openSearch}
    >
      <Search class="size-[19px]" strokeWidth={1.75} />
    </Button>
  {/if}

  <div class="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
    <ThemePicker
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
      {:else if !notifications}
        <p class="px-4 py-6 text-base text-kumo-subtle">{t("error_generic")}</p>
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
        <!-- Kumo's own link item renders no text in this version, so the item hands its props to a plain link. -->
        <DropdownMenu.Item>
          {#snippet child({ props }: { props: Record<string, unknown> })}
            <a {...props} href="/settings">
              <span
                data-kumo-part="icon"
                class="inline-flex shrink-0 items-center"
                ><Settings class="h-4 w-4" /></span
              >{t("settings")}
            </a>
          {/snippet}
        </DropdownMenu.Item>
        {#if user?.role === Role.Admin}
          <DropdownMenu.Item>
            {#snippet child({ props }: { props: Record<string, unknown> })}
              <a {...props} href="/admin">
                <span
                  data-kumo-part="icon"
                  class="inline-flex shrink-0 items-center"
                  ><ShieldCheck class="h-4 w-4" /></span
                >{t("administration")}
              </a>
            {/snippet}
          </DropdownMenu.Item>
        {/if}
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
