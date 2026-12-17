<script lang="ts">
  import type { Snippet } from "svelte";
  import { page } from "$app/state";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { t } from "#lib/i18n.ts";

  let { children }: { children: Snippet } = $props();

  const sections = [
    { href: "/admin", label: t("admin_server") },
    { href: "/admin/users", label: t("admin_users") },
    { href: "/admin/jobs", label: t("job_queues") },
  ];

  function isCurrent(href: string) {
    return href === "/admin"
      ? page.url.pathname === "/admin"
      : page.url.pathname.startsWith(href);
  }
</script>

<div class="mx-auto w-full max-w-6xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader title={t("administration")} description={t("admin_description")}>
    {#snippet actions()}
      <nav
        class="inline-flex w-max rounded-lg bg-kumo-fill p-0.5"
        aria-label={t("admin_sections")}
      >
        {#each sections as section (section.href)}
          <a
            class="rounded-md px-3 py-1 text-base font-medium whitespace-nowrap text-kumo-subtle hover:text-kumo-default aria-[current=page]:bg-kumo-base aria-[current=page]:text-kumo-default aria-[current=page]:shadow-xs aria-[current=page]:ring aria-[current=page]:ring-kumo-line"
            href={section.href}
            aria-current={isCurrent(section.href) ? "page" : undefined}
            >{section.label}</a
          >
        {/each}
      </nav>
    {/snippet}
  </PageHeader>

  {@render children()}
</div>
