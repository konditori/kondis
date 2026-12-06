<script lang="ts">
  import { Search, X } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
  import type {
    Exercise,
    ExercisePickHandler,
  } from "#lib/workout-store.svelte.ts";

  let {
    exercises,
    onpick,
    onclose,
  }: {
    exercises: Exercise[];
    onpick: ExercisePickHandler;
    onclose: () => void;
  } = $props();

  let query = $state("");
  let copyPrevious = $state(true);
  let picking = $state(false);
  let dialog: HTMLDialogElement;

  const shown = $derived.by(() => {
    const q = query.trim().toLocaleLowerCase();
    const live = exercises.filter((e) => !e.archived);
    return q
      ? live.filter((e) => e.name.toLocaleLowerCase().includes(q))
      : live;
  });

  $effect(() => {
    dialog.showModal();
  });
</script>

<dialog
  bind:this={dialog}
  class="picker"
  aria-labelledby="picker-title"
  {onclose}
>
  <header>
    <h2 id="picker-title">{t("strength_add_exercise")}</h2>
    <button
      type="button"
      class="icon"
      aria-label={t("close")}
      onclick={() => {
        dialog.close();
      }}><X size={22} /></button
    >
  </header>
  <label class="search">
    <Search size={18} />
    <span class="sr-only">{t("search")}</span>
    <!-- svelte-ignore a11y_autofocus -->
    <input
      type="search"
      bind:value={query}
      autofocus
      placeholder={t("strength_search_exercises")}
    />
  </label>
  <label class="copy">
    <input type="checkbox" bind:checked={copyPrevious} />
    {t("strength_copy_previous")}
  </label>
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
              dialog.close();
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
</dialog>

<style>
  .picker {
    width: min(32rem, 100vw);
    max-width: 100vw;
    height: min(44rem, 100dvh);
    max-height: 100dvh;
    margin: auto;
    padding: 1rem 1rem 0;
    border: 1px solid var(--border);
    border-radius: 1.25rem;
    background: var(--page);
    color: var(--color-kumo-default);
    flex-direction: column;
  }
  .picker[open] {
    display: flex;
  }
  .picker::backdrop {
    background: rgb(0 0 0 / 0.55);
    backdrop-filter: blur(4px);
  }
  @media (max-width: 640px) {
    .picker {
      width: 100vw;
      height: 100dvh;
      border: 0;
      border-radius: 0;
    }
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    font-size: 1.25rem;
    font-weight: 600;
  }
  .icon {
    display: grid;
    place-items: center;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 999px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.5rem;
    padding: 0 0.875rem;
    height: 3rem;
    border-radius: 999px;
    background: var(--color-kumo-tint);
    color: var(--color-kumo-subtle);
  }
  .search input {
    flex: 1;
    background: none;
    color: var(--color-kumo-default);
    font-size: 1.0625rem;
    outline: none;
  }
  .copy {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.875rem 0.25rem;
    color: var(--color-kumo-subtle);
  }
  .copy input {
    width: 1.125rem;
    height: 1.125rem;
    accent-color: var(--accent);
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
    color: var(--color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .empty {
    padding: 1.5rem 1rem;
    color: var(--color-kumo-subtle);
  }
</style>
