<script lang="ts">
  import { Search, X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { InputGroup } from "kumo-svelte/components/input-group";
  import { Tabs } from "kumo-svelte/components/tabs";
  import { t } from "#lib/i18n.ts";
  import type {
    Exercise,
    ExercisePickHandler,
  } from "#lib/workout-store.svelte.ts";

  let {
    exercises,
    replacing = false,
    onpick,
    onclose,
  }: {
    exercises: Exercise[];
    /** The picked exercise takes over another one's sets. */
    replacing?: boolean;
    onpick: ExercisePickHandler;
    onclose: () => void;
  } = $props();

  let query = $state("");
  let copyPrevious = $state(true);
  let picking = $state(false);
  let open = $state(true);
  const title = $derived(
    t(replacing ? "strength_replace_exercise" : "strength_add_exercise"),
  );

  const live = $derived(exercises.filter((e) => !e.archived));
  // Like StrengthLog, the picker opens on the exercises you log most.
  const mostUsed = $derived(
    live
      .filter((e) => e.useCount > 0)
      .sort((a, b) => b.useCount - a.useCount || a.name.localeCompare(b.name)),
  );
  let tab = $state<"most" | "all">("most");

  const shown = $derived.by(() => {
    const q = query.trim().toLocaleLowerCase();
    // A search looks through every exercise.
    if (q) return live.filter((e) => e.name.toLocaleLowerCase().includes(q));
    return tab === "most" && mostUsed.length ? mostUsed : live;
  });

  function close() {
    open = false;
    onclose();
  }
</script>

<Dialog
  bind:open
  {title}
  size="lg"
  disablePointerDismissal
  onOpenChange={(next: boolean) => {
    if (!next) onclose();
  }}
  class="exercise-picker"
>
  <Button
    variant="ghost"
    shape="circle"
    size="lg"
    class="absolute top-4 right-4"
    aria-label={t("close")}
    onclick={close}><X size={22} /></Button
  >
  <InputGroup size="lg" aria-label={t("search")} class="rounded-full">
    <InputGroup.Addon><Search size={18} /></InputGroup.Addon>
    <!-- The dialog would focus its close button first; the search is what the picker is for. -->
    <InputGroup.Input
      type="search"
      bind:value={query}
      {@attach (node: HTMLInputElement) => node.focus()}
      placeholder={t("strength_search_exercises")}
    />
  </InputGroup>
  {#if mostUsed.length && !query.trim()}
    <Tabs
      class="mt-3"
      aria-label={title}
      listClass="w-full [&>[data-kumo-part=tab]]:flex-1 [&>[data-kumo-part=tab]]:justify-center"
      value={tab}
      onValueChange={(value: string) => (tab = value as "most" | "all")}
      items={[
        { value: "most", label: t("strength_most_used") },
        { value: "all", label: t("strength_all_exercises") },
      ]}
    />
  {/if}
  <div class="copy">
    {#if !replacing}<Checkbox
        label={t("strength_copy_previous")}
        checked={copyPrevious}
        onCheckedChange={(checked: boolean) => (copyPrevious = checked)}
      />{/if}
  </div>
  <ul>
    {#each shown as exercise (exercise.id)}
      <li>
        <button
          type="button"
          disabled={picking}
          onclick={async () => {
            picking = true;
            try {
              await onpick(exercise, copyPrevious);
              close();
            } finally {
              picking = false;
            }
          }}
        >
          <span>{exercise.name}</span>
          {#if exercise.custom}<span class="tag">{t("strength_custom")}</span
            >{/if}
        </button>
      </li>
    {:else}
      <li class="empty">{t("strength_no_exercises", { query })}</li>
    {/each}
  </ul>
</Dialog>

<style>
  /* A full page on a phone, a tall panel on a wider screen. The list fills what is left and scrolls. */
  :global(.exercise-picker) {
    display: flex;
    flex-direction: column;
    top: 0;
    height: 100dvh;
    max-height: 100dvh;
    max-width: 100vw;
    padding: 1rem 1rem 0;
    border-radius: 0;
  }
  :global(.exercise-picker > :last-child) {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  @media (min-width: 640px) {
    :global(.exercise-picker) {
      top: 4rem;
      height: min(44rem, calc(100dvh - 6rem));
      max-width: calc(100vw - 2rem);
      border-radius: 0.75rem;
    }
  }
  .copy {
    padding: 0.875rem 0.25rem;
  }
  ul {
    flex: 1;
    overflow-y: auto;
    margin: 0 -1rem;
    padding-bottom: 1rem;
  }
  li button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 3.25rem;
    padding: 0 1rem;
    text-align: left;
    font-size: 1.0625rem;
  }
  li button:hover,
  li button:focus-visible {
    background: var(--color-kumo-tint);
  }
  .tag {
    color: var(--text-color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .empty {
    padding: 1.5rem 1rem;
    color: var(--text-color-kumo-subtle);
  }
</style>
