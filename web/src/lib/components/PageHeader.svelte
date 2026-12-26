<script lang="ts">
  import { ArrowLeft } from "@lucide/svelte";
  import type { Snippet } from "svelte";

  let {
    title,
    description,
    actions,
    back,
    lead,
  }: {
    title: string;
    description?: string;
    /** Buttons or links aligned with the title. */
    actions?: Snippet;
    /** The page this one belongs to, as a link above the title. */
    back?: { href: string; label: string };
    /** Other content above the title. */
    lead?: Snippet;
  } = $props();
</script>

<header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-8">
  <div class="grid min-w-0 gap-2">
    {#if back}
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
        href={back.href}><ArrowLeft size={16} /> {back.label}</a
      >
    {/if}
    {@render lead?.()}
    <h1 class="text-3xl font-semibold text-balance text-kumo-default">
      {title}
    </h1>
    {#if description}
      <p class="max-w-prose text-base text-kumo-subtle">{description}</p>
    {/if}
  </div>
  {#if actions}
    <div class="flex shrink-0 items-center gap-2">{@render actions()}</div>
  {/if}
</header>
