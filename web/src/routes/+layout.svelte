<script lang="ts">
  import "../app.css";
  import { goto } from "$app/navigation";
  import Sidebar from "#lib/components/Sidebar.svelte";
  import Topbar from "#lib/components/Topbar.svelte";
  import { catalogUrl, t } from "#lib/i18n.ts";
  import { TooltipProvider } from "kumo-svelte/components/tooltip";
  import { onMount, setContext } from "svelte";
  import { localeContext } from "#lib/locale.ts";

  let { children, data } = $props();
  setContext(localeContext, () => data.locale);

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
  {#if !data.authenticated}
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
