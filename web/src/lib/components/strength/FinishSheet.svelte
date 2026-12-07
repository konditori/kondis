<script lang="ts">
  import { X } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
  import { formatClock, formatKg } from "#lib/strength.ts";

  let {
    name,
    seconds,
    sets,
    volumeKg,
    records,
    hasOpenSets,
    open = $bindable(),
    busy,
    error,
    onfinish,
  }: {
    name: string;
    seconds: number;
    sets: number;
    volumeKg: number;
    records: string[];
    hasOpenSets: boolean;
    open: boolean;
    busy: boolean;
    error: string | null;
    onfinish: (input: {
      name: string;
      notes: string;
      feeling: number | null;
      completeRemaining: boolean;
    }) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let title = $state(name);
  let notes = $state("");
  let feeling = $state<number | null>(null);
  let choosing = $state(false);
  let dialog: HTMLDialogElement;

  function finish(completeRemaining = false) {
    choosing = false;
    onfinish({ name: title.trim() || name, notes, feeling, completeRemaining });
  }

  $effect(() => {
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  class="finish"
  aria-labelledby="finish-title"
  onclose={() => (open = false)}
>
  <header>
    <h2 id="finish-title">{t("strength_finish_title")}</h2>
    <button
      type="button"
      class="icon"
      aria-label={t("close")}
      onclick={() => (open = false)}><X size={22} /></button
    >
  </header>
  <dl class="stats">
    <div>
      <dt>{t("strength_duration")}</dt>
      <dd>{formatClock(seconds)}</dd>
    </div>
    <div>
      <dt>{t("strength_sets")}</dt>
      <dd>{sets}</dd>
    </div>
    <div>
      <dt>{t("strength_volume")}</dt>
      <dd>
        {formatKg(Math.round(volumeKg))} <small>{t("strength_unit_kg")}</small>
      </dd>
    </div>
  </dl>
  {#if records.length > 0}
    <ul class="records">
      {#each records as record, index (index)}<li>
          <span class="coin">{t("strength_pr_badge")}</span>{record}
        </li>{/each}
    </ul>
  {/if}
  <form
    onsubmit={(event) => {
      event.preventDefault();
      if (hasOpenSets) choosing = true;
      else finish();
    }}
  >
    <label class="text">
      <span>{t("strength_workout_name")}</span>
      <input bind:value={title} />
    </label>
    <fieldset>
      <legend>{t("strength_feeling")}</legend>
      <div class="feel">
        {#each [1, 2, 3, 4, 5] as value (value)}
          <button
            type="button"
            aria-pressed={feeling === value}
            onclick={() => (feeling = feeling === value ? null : value)}
            >{value}</button
          >
        {/each}
      </div>
    </fieldset>
    <label class="text">
      <span>{t("strength_notes")}</span>
      <textarea rows="3" bind:value={notes}></textarea>
    </label>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if choosing && hasOpenSets}
      <div class="grid gap-2 rounded-lg border border-kumo-hairline p-3">
        <p>{t("strength_unchecked_prompt")}</p>
        <button
          type="button"
          class="primary"
          disabled={busy}
          onclick={() => finish(true)}
          >{t("strength_complete_remaining")}</button
        >
        <button
          type="button"
          class="py-2 text-kumo-link"
          disabled={busy}
          onclick={() => finish()}>{t("strength_remove_remaining")}</button
        >
        <button
          type="button"
          class="py-2 text-kumo-subtle"
          onclick={() => {
            choosing = false;
            open = false;
          }}>{t("strength_keep_logging")}</button
        >
      </div>
    {:else}
      <button type="submit" class="primary" disabled={busy}
        >{t("strength_save_workout")}</button
      >
    {/if}
  </form>
</dialog>

<style>
  .finish {
    width: min(30rem, 100vw);
    max-width: 100vw;
    max-height: 100dvh;
    margin: auto;
    padding: 1rem 1.25rem 1.25rem;
    border: 1px solid var(--border);
    border-radius: 1.25rem;
    background: var(--page);
    color: var(--color-kumo-default);
  }
  .finish::backdrop {
    background: rgb(0 0 0 / 0.55);
    backdrop-filter: blur(4px);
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
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin: 0.75rem 0 1rem;
  }
  dt {
    color: var(--color-kumo-subtle);
    font-size: 0.875rem;
  }
  dd {
    font-size: 1.5rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  dd small {
    font-size: 0.8125rem;
    color: var(--color-kumo-subtle);
  }
  .records {
    display: grid;
    gap: 0.5rem;
    margin-bottom: 1rem;
  }
  .records li {
    display: flex;
    align-items: center;
    gap: 0.625rem;
  }
  .coin {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    border-radius: 999px;
    background: var(--color-medal-gold);
    color: var(--page);
    font-size: 0.6875rem;
    font-weight: 800;
  }
  form {
    display: grid;
    gap: 1rem;
  }
  .text {
    display: grid;
    gap: 0.25rem;
  }
  .text span,
  legend {
    color: var(--color-kumo-subtle);
    font-size: 0.875rem;
  }
  .text input,
  textarea {
    padding: 0.625rem 0.75rem;
    border-radius: 0.75rem;
    background: var(--color-kumo-tint);
    font-size: 1rem;
  }
  .feel {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 0.5rem;
    margin-top: 0.375rem;
  }
  .feel button {
    height: 2.75rem;
    border-radius: 999px;
    border: 1.5px solid var(--border-strong);
    font-weight: 600;
  }
  .feel button[aria-pressed="true"] {
    background: var(--accent-fill, var(--accent));
    border-color: transparent;
    color: var(--on-accent-fill);
  }
  .error {
    color: var(--color-kumo-danger, #d33);
  }
  .primary {
    height: 3.25rem;
    border-radius: 999px;
    background: var(--accent-fill, var(--accent));
    color: var(--on-accent-fill);
    font-weight: 600;
  }
  .primary:disabled {
    opacity: 0.6;
  }
</style>
