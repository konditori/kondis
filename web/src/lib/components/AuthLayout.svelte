<script lang="ts">
  import type { Snippet } from "svelte";
  import ThemePicker from "../../../../packages/theme/ThemePicker.svelte";
  import { t } from "#lib/i18n.ts";

  let {
    title,
    lede,
    children,
    footer,
  }: {
    title: string;
    lede?: string;
    children: Snippet;
    footer?: Snippet;
  } = $props();
</script>

<main
  class="grid min-h-[calc(100vh-4px)] lg:grid-cols-[minmax(0,1fr)_minmax(0,34rem)]"
>
  <section
    class="relative hidden overflow-hidden bg-signal p-12 text-on-signal lg:flex lg:flex-col lg:justify-between"
    aria-hidden="true"
  >
    <!-- Contour lines in the spirit of a route map. -->
    <svg
      class="pointer-events-none absolute inset-0 size-full opacity-20"
      viewBox="0 0 600 800"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
    >
      {#each Array.from({ length: 10 }, (_, index) => index) as ring}
        <ellipse
          cx={340 + ring * 7}
          cy={440 - ring * 9}
          rx={50 + ring * 44}
          ry={34 + ring * 31}
          transform="rotate(-24 340 440)"
        />
      {/each}
    </svg>
    <span class="relative flex items-center gap-3 text-2xl font-semibold">
      <span class="text-4xl leading-none">😰</span>{t("app_name")}
    </span>
    <p
      class="relative max-w-md text-5xl leading-[1.05] font-semibold text-balance"
    >
      {t("app_description")}
    </p>
  </section>

  <section class="relative flex flex-col px-6 py-6 sm:px-12">
    <div class="flex items-center justify-between gap-4">
      <a
        class="flex items-center gap-2 text-xl font-semibold text-kumo-default lg:invisible"
        href="/login"
        aria-label={t("app_name")}
        ><span class="text-2xl leading-none" aria-hidden="true">😰</span>{t(
          "app_name",
        )}</a
      >
      <ThemePicker
        label={t("appearance")}
        system={t("theme_system")}
        light={t("theme_light")}
        dark={t("theme_dark")}
      />
    </div>

    <div class="mx-auto grid w-full max-w-sm flex-1 content-center gap-8 py-12">
      <div class="grid gap-2">
        <h1 class="text-3xl font-semibold text-balance">{title}</h1>
        {#if lede}<p class="text-base text-kumo-subtle">{lede}</p>{/if}
      </div>
      {@render children()}
      {#if footer}
        <p class="text-base text-kumo-subtle">{@render footer()}</p>
      {/if}
    </div>
  </section>
</main>
