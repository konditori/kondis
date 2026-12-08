<script lang="ts">
  import { t } from "#lib/i18n.ts";

  let { current }: { current: "run" | "ride" | "strength" | null } = $props();

  const tabs = [
    { key: "run", href: "/best-efforts/run/5k", label: t("run") },
    { key: "ride", href: "/best-efforts/ride/10k", label: t("ride") },
    {
      key: "strength",
      href: "/best-efforts/strength",
      label: t("best_efforts_strength"),
    },
  ] as const;
</script>

<nav
  class="inline-flex w-max rounded-lg bg-kumo-fill p-0.5"
  aria-label={t("best_effort_sport")}
>
  {#each tabs as tab (tab.key)}
    <a
      class="rounded-md px-3 py-1 text-base font-medium text-kumo-subtle hover:text-kumo-default aria-[current=page]:bg-kumo-base aria-[current=page]:text-kumo-default aria-[current=page]:shadow-xs aria-[current=page]:ring aria-[current=page]:ring-kumo-line"
      href={tab.href}
      aria-current={current === tab.key ? "page" : undefined}>{tab.label}</a
    >
  {/each}
</nav>
