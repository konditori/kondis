<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLFormAttributes } from "svelte/elements";

  /* One part of a settings page: what it is about on the left, its controls on the right. */
  let {
    as = "section",
    title,
    description,
    children,
    ...rest
  }: {
    as?: "section" | "form";
    title: string;
    description?: string;
    children?: Snippet;
  } & Omit<HTMLFormAttributes, "class" | "title"> = $props();
</script>

<svelte:element
  this={as}
  {...rest}
  class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
>
  <div class="grid content-start gap-1.5">
    <h2 class="text-lg font-semibold">{title}</h2>
    {#if description}<p class="text-base text-kumo-subtle">
        {description}
      </p>{/if}
  </div>
  {@render children?.()}
</svelte:element>
