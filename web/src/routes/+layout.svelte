<script lang="ts">
  import "../app.css";
  import { goto } from "$app/navigation";
  import Sidebar from "#lib/components/Sidebar.svelte";
  import Topbar from "#lib/components/Topbar.svelte";
  import { t } from "#lib/i18n.ts";
  import { TooltipProvider } from "kumo-svelte/components/tooltip";
  import { setContext } from "svelte";
  import { localeContext } from "#lib/locale.ts";

  let { children, data } = $props();
  setContext(localeContext, () => data.locale);
</script>

<svelte:head
  ><title>{t("app_name")}</title><meta
    name="description"
    content={t("app_description")}
  /></svelte:head
>

<!-- Kumo's tooltips, which its copy buttons use, fail without this. -->
<TooltipProvider>
  {#if !data.authenticated}
    {@render children()}
  {:else}
    <Sidebar user={data.user} />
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
