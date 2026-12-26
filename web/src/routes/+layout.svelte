<script lang="ts">
  import "../app.css";
  import { afterNavigate, goto, invalidate } from "$app/navigation";
  import { page } from "$app/state";
  import {
    ACCOUNT_DEPENDENCY,
    checkAccount,
    isPublicPage,
  } from "#lib/account.ts";
  import Sidebar from "#lib/components/Sidebar.svelte";
  import Topbar from "#lib/components/Topbar.svelte";
  import { catalogUrl, t } from "#lib/i18n.ts";
  import { forgetFeed } from "#lib/kept-feed.ts";
  import { TooltipProvider } from "kumo-svelte/components/tooltip";
  import { onMount, setContext } from "svelte";
  import { localeContext } from "#lib/locale.ts";

  let { children, data } = $props();
  setContext(localeContext, () => data.locale);

  // The account stays from page to page, so the address says whether this one shows it.
  const publicPage = $derived(isPublicPage(page.url.pathname));

  /* The page is on screen already, so nothing waits for this. The server decides about every request of the page by
     itself: this is for a session that ended, another person signed in from another tab, or a new role or name. */
  afterNavigate(async ({ type }) => {
    // The server has just loaded the account.
    if (type === "enter" || publicPage || !data.user) return;
    const account = await checkAccount(data.user);
    // A new document, so that nothing of the last account stays in memory. The server sends it to the login page.
    if (account === "gone") window.location.reload();
    else if (account === "changed") await invalidate(ACCOUNT_DEPENDENCY);
  });

  /* Tells the other tabs whose session this is. The feed they keep in memory must not be drawn again for someone else,
     nor after signing out, not even until the server has answered. */
  onMount(() => {
    const tabs = new BroadcastChannel("kondis:account");
    tabs.onmessage = ({ data: id }) => {
      if (id !== data.user?.id) forgetFeed();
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
  {#if !data.authenticated || publicPage}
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
