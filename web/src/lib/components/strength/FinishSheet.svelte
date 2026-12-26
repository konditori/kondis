<script lang="ts">
  import { X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { Input } from "kumo-svelte/components/input";
  import { InputArea } from "kumo-svelte/components/input-area";
  import { t } from "#lib/i18n.ts";
  import {
    formatClock,
    formatKg,
    toUnit,
    type WeightUnit,
  } from "#lib/strength.ts";

  let {
    name,
    seconds,
    sets,
    volumeKg,
    unit = "kg",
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
    unit?: WeightUnit;
    records: string[];
    hasOpenSets: boolean;
    open: boolean;
    busy: boolean;
    error: string | null;
    onfinish: (input: {
      name: string;
      notes: string;
      feeling: number | null;
      sleep: number | null;
      calories: number | null;
      stress: number | null;
      completeRemaining: boolean;
    }) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let title = $state(name);
  let notes = $state("");
  // Each question is 1 to 5, or null while it is left alone.
  let answers = $state<Record<Question, number | null>>({
    feeling: null,
    sleep: null,
    calories: null,
    stress: null,
  });
  type Question = "feeling" | "sleep" | "calories" | "stress";
  const questions: { key: Question; label: string; scale: string[] }[] = [
    {
      key: "feeling",
      label: t("strength_feeling"),
      scale: [
        t("strength_scale_poor"),
        t("strength_scale_normal"),
        t("strength_scale_good"),
      ],
    },
    {
      key: "sleep",
      label: t("strength_checkin_sleep"),
      scale: [
        t("strength_scale_poor"),
        t("strength_scale_normal"),
        t("strength_scale_good"),
      ],
    },
    {
      key: "calories",
      label: t("strength_checkin_calories"),
      scale: [
        t("strength_scale_deficit"),
        t("strength_scale_balance"),
        t("strength_scale_surplus"),
      ],
    },
    {
      key: "stress",
      label: t("strength_checkin_stress"),
      scale: [t("strength_scale_stressful"), "", t("strength_scale_relaxed")],
    },
  ];
  let choosing = $state(false);

  function finish(completeRemaining = false) {
    choosing = false;
    onfinish({
      name: title.trim() || name,
      notes,
      ...answers,
      completeRemaining,
    });
  }
</script>

<Dialog
  bind:open
  title={t("strength_finish_title")}
  size="lg"
  disablePointerDismissal
  class="p-5"
>
  <Button
    variant="ghost"
    shape="circle"
    size="lg"
    class="absolute top-4 right-4"
    aria-label={t("close")}
    onclick={() => (open = false)}><X size={22} /></Button
  >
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
        {formatKg(Math.round(toUnit(volumeKg, unit)))}
        <small
          >{t(unit === "lb" ? "strength_unit_lb" : "strength_unit_kg")}</small
        >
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
    <Input label={t("strength_workout_name")} bind:value={title} />
    <InputArea label={t("strength_notes")} rows={3} bind:value={notes} />
    <div class="check-in">
      {#each questions as question (question.key)}
        {@const value = answers[question.key]}
        <div class="question">
          <div class="question-head">
            <label for="check-in-{question.key}">{question.label}</label>
            {#if value !== null}<Button
                variant="ghost"
                size="sm"
                class="clear"
                onclick={() => (answers[question.key] = null)}
                >{t("strength_checkin_clear")}</Button
              >{/if}
          </div>
          <input
            id="check-in-{question.key}"
            type="range"
            min="1"
            max="5"
            step="1"
            class:answered={value !== null}
            value={value ?? 3}
            aria-valuetext={value === null
              ? t("strength_checkin_unanswered")
              : undefined}
            oninput={(event) =>
              (answers[question.key] = Number(event.currentTarget.value))}
            onpointerdown={(event) =>
              (answers[question.key] = Number(event.currentTarget.value))}
          />
          <div class="scale" aria-hidden="true">
            {#each question.scale as word, index (index)}<span>{word}</span
              >{/each}
          </div>
        </div>
      {/each}
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if choosing && hasOpenSets}
      <div class="grid gap-2 rounded-lg border border-kumo-hairline p-3">
        <p>{t("strength_unchecked_prompt")}</p>
        <Button
          variant="primary"
          size="lg"
          class="w-full justify-center"
          disabled={busy}
          loading={busy}
          onclick={() => finish(true)}
          >{t("strength_complete_remaining")}</Button
        >
        <Button
          variant="secondary"
          class="w-full justify-center"
          disabled={busy}
          onclick={() => finish()}>{t("strength_remove_remaining")}</Button
        >
        <Button
          variant="ghost"
          class="w-full justify-center"
          onclick={() => {
            choosing = false;
            open = false;
          }}>{t("strength_keep_logging")}</Button
        >
      </div>
    {:else}
      <Button
        type="submit"
        variant="primary"
        size="lg"
        class="w-full justify-center"
        disabled={busy}
        loading={busy}>{t("strength_save_workout")}</Button
      >
    {/if}
  </form>
</Dialog>

<style>
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    margin-bottom: 1rem;
  }
  dt {
    color: var(--text-color-kumo-subtle);
    font-size: 0.875rem;
  }
  dd {
    font-size: 1.5rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  dd small {
    font-size: 0.8125rem;
    color: var(--text-color-kumo-subtle);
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
  .check-in {
    display: grid;
    gap: 1.25rem;
    padding: 1rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
    background: var(--color-kumo-base);
  }
  .question-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
    font-weight: 500;
  }
  .question-head :global(.clear) {
    color: var(--accent-text, var(--accent));
  }
  /* A question left alone sits quiet in the middle; once touched it fills in the accent. */
  input[type="range"] {
    width: 100%;
    margin: 0.5rem 0 0.25rem;
    accent-color: var(--border-strong);
    opacity: 0.7;
  }
  input[type="range"].answered {
    accent-color: var(--accent);
    opacity: 1;
  }
  input[type="range"]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
  .scale {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    color: var(--text-color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .scale span:nth-child(2) {
    text-align: center;
  }
  .scale span:last-child {
    text-align: right;
  }
  .error {
    color: var(--text-color-kumo-danger);
  }
</style>
