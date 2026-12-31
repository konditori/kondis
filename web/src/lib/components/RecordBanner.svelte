<script lang="ts">
  import { Trophy } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";

  /* The strip across an activity's card with the best thing about it, tinted in the colour of its medal. */
  let {
    medal,
    text,
    label = text,
    more = 0,
    href,
    onclick,
  }: {
    /** A CSS colour. */
    medal: string;
    text: string;
    /** Read in place of `text` by screen readers. */
    label?: string;
    /** How many other lifts have a record or medal. */
    more?: number;
    /** Without it the banner is no link. */
    href?: string;
    onclick?: (event: MouseEvent) => void;
  } = $props();
</script>

<svelte:element
  this={href ? "a" : "div"}
  class="activity-pr-banner group/pr flex items-center gap-3 border-t border-kumo-line bg-[color-mix(in_oklch,var(--pr-medal)_7%,var(--surface))] px-4 pt-2 pb-3 sm:px-5"
  style:--pr-medal={medal}
  {href}
  onclick={href ? onclick : undefined}
  role={href ? undefined : "group"}
  aria-label={more > 0
    ? `${label}, ${t("strength_achievement_more", { count: more })}`
    : label}
>
  <span
    class="grid size-8 shrink-0 place-items-center rounded-full bg-[color-mix(in_oklch,var(--pr-medal)_20%,var(--surface))] text-[var(--pr-medal)]"
    aria-hidden="true"
    ><Trophy
      size={18}
      strokeWidth={2}
      class="fill-[color-mix(in_oklch,currentColor_35%,transparent)]"
    /></span
  >
  <strong
    class={[
      "min-w-0 text-base font-semibold text-kumo-default [text-box:trim-both_cap_alphabetic]",
      href &&
        "group-hover/pr:underline group-hover/pr:decoration-kumo-line group-hover/pr:underline-offset-4",
    ]}>{text}</strong
  >
  {#if more > 0}
    <span
      class={[
        "ml-auto shrink-0 text-base text-kumo-subtle [text-box:trim-both_cap_alphabetic]",
        href && "group-hover/pr:text-kumo-default",
      ]}>{t("strength_achievement_more", { count: more })}</span
    >
  {/if}
</svelte:element>
