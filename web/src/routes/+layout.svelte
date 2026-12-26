<script lang="ts">
  import "../app.css";
  import {
    beforeNavigate,
    goto,
    invalidate,
    invalidateAll,
  } from "$app/navigation";
  import { page } from "$app/state";
  import {
    ACCOUNT_DEPENDENCY,
    checkAccount,
    isPublicPage,
    loginAddress,
  } from "#lib/account.ts";
  import Sidebar from "#lib/components/Sidebar.svelte";
  import Topbar from "#lib/components/Topbar.svelte";
  import { dropWaitingUploads } from "#lib/activity-upload-queue.ts";
  import { catalogUrl, t } from "#lib/i18n.ts";
  import { forgetFeed } from "#lib/kept-feed.ts";
  import { TooltipProvider } from "kumo-svelte/components/tooltip";
  import { onMount, setContext } from "svelte";
  import { localeContext } from "#lib/locale.ts";

  let { children, data } = $props();
  setContext(localeContext, () => data.locale);

  // The account stays from page to page, so the address says whether this one shows it.
  const publicPage = $derived(isPublicPage(page.url.pathname));

  /** The account on the page is gone, and the one after it is not there yet. */
  let accountGone = $state(false);

  /* Asked while the next page loads, and nothing waits for the answer. The server decides about every request of the
     page by itself: this is for a session that ended, another person signed in from another tab, or a new role or
     name. */
  beforeNavigate(async ({ to, willUnload, shallow, complete }) => {
    // A shallow one stays on its page, such as the search in the feed with each letter.
    if (willUnload || shallow || !to || !data.user) return;
    if (isPublicPage(to.url.pathname)) return;
    const account = await checkAccount(data.user);
    if (account === "same") return;
    // Until the new account or the login page is there, nothing of the last one stays on screen.
    accountGone = account !== "changed";
    if (accountGone) forgetFeed();
    try {
      if (account === "ended") {
        // After going back, the address is the one of the next page already.
        const replace = window.location.href === to.url.href;
        await goto(loginAddress(to.url), { replace, invalidateAll: true });
        return;
      }
      await complete.catch(() => {});
      await (accountGone ? invalidateAll() : invalidate(ACCOUNT_DEPENDENCY));
    } finally {
      accountGone = false;
    }
  });

  /* Tells the other tabs whose session this is. The feed they keep in memory must not be drawn again for someone else,
     nor after signing out, not even until the server has answered. */
  onMount(() => {
    const tabs = new BroadcastChannel("kondis:account");
    tabs.onmessage = async ({ data: id }) => {
      if (id === data.user?.id) return;
      forgetFeed();
      if (!data.user) return;
      // A public page has no account either, and only the server knows whether the session ended.
      if (id || (await checkAccount(data.user)) === "ended")
        dropWaitingUploads();
    };
    tabs.postMessage(data.user?.id);
    return () => tabs.close();
  });

  /* Marks the page once it has hydrated. Until then the server's buttons have no handlers and a click does
     nothing, so browser tests wait for this before they act. */
  onMount(() => {
    document.documentElement.dataset.hydrated = "";
  });
</script>

<svelte:head
  ><title>{t("app_name")}</title><meta
    name="description"
    content={t("app_description")}
  /><link
    rel="preload"
    as="fetch"
    crossorigin="anonymous"
    href={catalogUrl()}
  /></svelte:head
>

<!-- Kumo's tooltips, which its copy buttons use, fail without this. -->
<TooltipProvider>
  {#if accountGone}
    <!-- Every part of the page starts over with the next account. -->
  {:else if !data.authenticated || publicPage}
    {@render children()}
  {:else}
    <Sidebar />
    <Topbar
      user={data.user}
      eventsUrl={data.eventsUrl}
      onUpload={() => void goto("/upload")}
    />
    <main class="min-h-screen pt-16 pb-20 md:pb-0 md:pl-60">
      {@render children()}
    </main>
  {/if}
</TooltipProvider>
