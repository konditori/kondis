<script lang="ts">
  let {
    name,
    src = null,
    size = 48,
  }: { name: string; src?: string | null; size?: number } = $props();
  let failedSrc = $state<string | null>(null);
  const initial = $derived(name.trim().slice(0, 1).toUpperCase() || "?");
</script>

<span
  class="user-avatar grid size-(--avatar-size) shrink-0 place-items-center overflow-hidden rounded-full bg-signal-text text-[calc(var(--avatar-size)*0.42)] leading-none font-semibold text-kumo-inverse"
  role="img"
  style={`--avatar-size: ${size}px`}
  aria-label={name}
  title={name}
>
  {#if src && src !== failedSrc}
    <img
      class="size-full object-cover"
      {src}
      alt=""
      onerror={() => (failedSrc = src)}
    />
  {:else}
    <span aria-hidden="true">{initial}</span>
  {/if}
</span>
