<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    title,
    description,
    actions,
    lead,
  }: {
    title: string;
    description?: string;
    /** Buttons or links aligned with the title. */
    actions?: Snippet;
    /** Content above the title, such as a back link. */
    lead?: Snippet;
  } = $props();
</script>

<header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-8">
  <div class="grid min-w-0 gap-2">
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
