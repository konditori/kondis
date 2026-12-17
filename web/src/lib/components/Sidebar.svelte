<script lang="ts">
  import { Role } from "@kondis/sdk";
  import {
    Activity,
    CircleUser,
    ShieldCheck,
    Trophy,
    Users,
  } from "@lucide/svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { t } from "#lib/i18n.ts";
  import { buildInfo } from "#lib/build-info.ts";
  import RecordDialog from "#lib/components/RecordDialog.svelte";

  let { user }: { user?: { role: Role } } = $props();
  let recording = $state(false);

  const items = $derived([
    { href: "/", label: t("home"), short: t("home"), icon: Activity },
    { href: "/you", label: t("you"), short: t("you"), icon: CircleUser },
    {
      href: "/best-efforts",
      label: t("best_efforts"),
      short: t("best_efforts"),
      icon: Trophy,
    },
    { href: "/people", label: t("people"), short: t("people"), icon: Users },
    ...(user?.role === Role.Admin
      ? [
          {
            href: "/admin",
            label: t("administration"),
            short: t("admin_short"),
            icon: ShieldCheck,
          },
        ]
      : []),
  ]);

  function isCurrent(href: string) {
    return href === "/"
      ? page.url.pathname === "/"
      : page.url.pathname.startsWith(href);
  }

  function goHome(event: MouseEvent) {
    event.preventDefault();
    window.dispatchEvent(new Event("kondis:clear-search"));
    if (page.url.pathname !== "/" || page.url.search)
      void goto("/", { replace: true });
  }
</script>

<!-- The camera's record button: a ring with a filled dot. The one mark in the
     navigation that is an action rather than a place. -->
{#snippet recordMark(size: number)}
  <span class="record-mark" style:--size="{size}px" aria-hidden="true"></span>
{/snippet}

<aside
  class="fixed top-0 bottom-0 left-0 z-30 hidden w-60 flex-col border-r border-kumo-line bg-shell md:flex"
>
  <a
    class="flex h-16 shrink-0 items-center gap-2.5 px-5 text-xl font-semibold text-kumo-default"
    href="/"
    data-sveltekit-preload-data="hover"
    onclick={goHome}
    aria-label={t("kondis_home")}
  >
    <span class="text-2xl leading-none" aria-hidden="true">😰</span>
    <span>{t("app_name")}</span>
  </a>

  <nav class="grid gap-0.5 px-3 pt-3" aria-label={t("primary_navigation")}>
    {#each items as item, index (item.href)}
      {#if index === 1}
        <button
          type="button"
          class="record flex h-9 items-center gap-3 rounded-md px-3 text-left font-medium text-kumo-default hover:bg-kumo-tint"
          aria-haspopup="dialog"
          onclick={() => (recording = true)}
        >
          {@render recordMark(18)}
          {t("record")}
        </button>
      {/if}
      <a
        class="relative flex h-9 items-center gap-3 rounded-md px-3 font-medium text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default aria-[current=page]:bg-kumo-base aria-[current=page]:text-kumo-default aria-[current=page]:shadow-xs aria-[current=page]:ring aria-[current=page]:ring-kumo-line"
        href={item.href}
        aria-current={isCurrent(item.href) ? "page" : undefined}
        data-sveltekit-preload-data={item.href === "/" ? "hover" : undefined}
        onclick={item.href === "/" ? goHome : undefined}
      >
        <item.icon size={18} strokeWidth={1.75} />
        {item.label}
      </a>
    {/each}
  </nav>

  <div
    class="mt-auto grid gap-0.5 px-5 pb-5 text-xs text-kumo-subtle"
    title={buildInfo.revision
      ? `${buildInfo.version} · ${buildInfo.revision}`
      : buildInfo.version}
  >
    <span class="font-medium text-kumo-default">v. {buildInfo.version}</span>
    {#if buildInfo.branch}<span>{buildInfo.branch}</span>{/if}
    {#if buildInfo.commit}
      <span>{buildInfo.commit}</span>
    {:else if buildInfo.buildType === "development"}
      <span>{t("development_build")}</span>
    {/if}
  </div>
</aside>

<nav
  class="fixed inset-x-0 bottom-0 z-30 grid auto-cols-fr grid-flow-col border-t border-kumo-line bg-shell/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
  aria-label={t("mobile_navigation")}
>
  {#each items as item, index (item.href)}
    {#if index === 1}
      <button
        type="button"
        class="record flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-kumo-default"
        aria-haspopup="dialog"
        onclick={() => (recording = true)}
      >
        {@render recordMark(20)}
        <span>{t("record")}</span>
      </button>
    {/if}
    <a
      class="flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-kumo-subtle aria-[current=page]:text-signal-text"
      href={item.href}
      aria-current={isCurrent(item.href) ? "page" : undefined}
      data-sveltekit-preload-data={item.href === "/" ? "hover" : undefined}
      onclick={item.href === "/" ? goHome : undefined}
    >
      <item.icon size={20} strokeWidth={1.75} />
      <span>{item.short}</span>
    </a>
  {/each}
</nav>

<RecordDialog bind:open={recording} />

<style>
  .record-mark {
    display: grid;
    width: var(--size);
    height: var(--size);
    place-items: center;
    border: 1.5px solid currentColor;
    border-radius: 999px;
  }
  .record-mark::after {
    content: "";
    width: calc(var(--size) / 2);
    height: calc(var(--size) / 2);
    border-radius: 999px;
    background: var(--accent);
    transition: scale 120ms ease-out;
  }
  .record:hover .record-mark::after,
  .record:focus-visible .record-mark::after {
    scale: 1.2;
  }
  @media (prefers-reduced-motion: reduce) {
    .record-mark::after {
      transition: none;
    }
  }
</style>
