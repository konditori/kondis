<script lang="ts">
  import type { Component } from "svelte";

  let {
    icon: Icon,
    title,
    hint,
    formats,
    disabled = false,
    onbrowse,
    ondropfiles,
  }: {
    icon: Component<{ size?: number; strokeWidth?: number }>;
    title: string;
    hint: string;
    formats: string;
    disabled?: boolean;
    onbrowse: () => void;
    ondropfiles: (files: File[]) => void;
  } = $props();
  let dragging = $state(false);
</script>

<button
  class={[
    "group grid w-full justify-items-center gap-1.5 rounded-lg border-2 border-dashed px-6 py-10 text-center disabled:cursor-not-allowed disabled:opacity-60",
    dragging
      ? "border-signal bg-signal-soft"
      : "border-kumo-line bg-kumo-elevated hover:border-kumo-interact hover:bg-kumo-tint",
  ]}
  type="button"
  {disabled}
  onclick={onbrowse}
  ondragover={(event) => {
    event.preventDefault();
    dragging = true;
  }}
  ondragleave={() => (dragging = false)}
  ondrop={(event) => {
    event.preventDefault();
    dragging = false;
    ondropfiles(Array.from(event.dataTransfer?.files ?? []));
  }}
>
  <span
    class="mb-2 grid size-12 place-items-center rounded-full bg-kumo-base text-signal-text shadow-xs ring ring-kumo-line"
    ><Icon size={22} strokeWidth={1.75} /></span
  >
  <strong class="text-lg font-semibold text-kumo-default">{title}</strong>
  <span class="text-base text-kumo-subtle">{hint}</span>
  <span class="text-base text-kumo-subtle">{formats}</span>
</button>
