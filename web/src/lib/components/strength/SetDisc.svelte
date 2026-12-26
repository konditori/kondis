<script lang="ts">
  import { t } from "#lib/i18n.ts";
  import WarmupIcon from "./WarmupIcon.svelte";

  let {
    label,
    warmup = false,
    done,
    record,
    pendingRecord = false,
    onclick,
  }: {
    label: string;
    /** Shows the warm-up figure in place of the label. */
    warmup?: boolean;
    done: boolean;
    record: boolean;
    /** The set is open, and with its values it would be a record. */
    pendingRecord?: boolean;
    onclick: () => void;
  } = $props();

  // The gold coin shows once, right after the set is checked, then settles.
  let coin = $state(false);
  // Undefined until the first run, so a record already there on load stays settled.
  let wasRecord: boolean | undefined;
  $effect(() => {
    if (record && wasRecord === false) {
      coin = true;
      const timer = setTimeout(() => (coin = false), 2000);
      wasRecord = record;
      return () => {
        clearTimeout(timer);
        coin = false;
      };
    }
    wasRecord = record;
  });

  // The name replaces what the button shows, so it says that too.
  const name = $derived(
    [
      warmup
        ? t("strength_kind_warmup")
        : t("strength_set_number", { number: label }),
      ...(record || pendingRecord ? [t("strength_record")] : []),
      t(done ? "strength_uncheck_set" : "strength_check_set"),
    ].join(", "),
  );
</script>

<button
  type="button"
  class="disc"
  class:done
  class:record
  class:coin
  aria-pressed={done}
  aria-label={name}
  {onclick}
>
  {#if coin}
    <span class="coin-face">{t("strength_pr_badge")}</span>
  {:else}
    {#if warmup}<WarmupIcon size={24} />{:else}<span>{label}</span>{/if}
    {#if record || pendingRecord}<span
        class="badge"
        class:pending={pendingRecord}>{t("strength_pr_badge")}</span
      >{/if}
  {/if}
</button>

<style>
  .disc {
    position: relative;
    display: grid;
    place-items: center;
    width: 3rem;
    height: 3rem;
    flex-shrink: 0;
    border-radius: 999px;
    border: 1.5px solid var(--color-kumo-line, var(--border-strong));
    color: var(--color-kumo-subtle, var(--text-muted));
    font-weight: 600;
    font-size: 1.0625rem;
    font-variant-numeric: tabular-nums;
    transition:
      background-color 160ms ease,
      border-color 160ms ease;
  }
  .disc:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .done {
    background: color-mix(in oklab, var(--color-kumo-success) 22%, transparent);
    border-color: var(--color-kumo-success);
    border-width: 2px;
    color: var(--color-kumo-default);
  }
  .record {
    background: var(--color-medal-gold-soft);
    border-color: var(--color-medal-gold);
    border-width: 2px;
    color: var(--color-kumo-default);
  }
  .badge {
    position: absolute;
    top: -0.35rem;
    right: -0.5rem;
    padding: 0 0.25rem;
    border-radius: 0.375rem;
    background: var(--color-medal-gold);
    color: var(--page);
    font-size: 0.625rem;
    font-weight: 700;
    line-height: 1.1rem;
  }
  /* An open set that would be a record: the badge without the gold disc, filled in once it is done. */
  .badge.pending {
    background: var(--color-kumo-base, var(--page));
    color: var(--color-medal-gold);
    box-shadow: inset 0 0 0 1.5px var(--color-medal-gold);
  }
  .coin {
    background: var(--color-medal-gold);
    border-color: var(--color-medal-gold);
    animation: coin-in 320ms cubic-bezier(0.2, 1.6, 0.4, 1);
  }
  .coin-face {
    color: var(--page);
    font-weight: 800;
    letter-spacing: 0.02em;
  }
  @keyframes coin-in {
    from {
      transform: scale(0.4) rotate(-20deg);
    }
    to {
      transform: scale(1) rotate(0);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .coin {
      animation: none;
    }
  }
</style>
