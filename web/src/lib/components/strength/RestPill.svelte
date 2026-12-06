<script lang="ts">
  import { Pause, Play, RotateCcw } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
  import { formatClock } from "#lib/strength.ts";

  let {
    startedAt,
    endsAt,
    now,
    defaultSeconds,
    onrestart,
    onadjust,
    onstop,
  }: {
    startedAt: string | null;
    endsAt: string | null;
    now: number;
    defaultSeconds: number;
    onrestart: () => void;
    onadjust: (delta: number) => void;
    onstop: () => void;
  } = $props();

  const total = $derived(
    startedAt && endsAt
      ? (new Date(endsAt).getTime() - new Date(startedAt).getTime()) / 1000
      : defaultSeconds,
  );
  const left = $derived(endsAt ? (new Date(endsAt).getTime() - now) / 1000 : 0);
  const running = $derived(endsAt !== null && left > 0);
  const progress = $derived(running ? Math.min(1, 1 - left / total) : 0);

  // One pulse and a buzz when rest runs out.
  let finished = $state(false);
  let wasRunning = false;
  $effect(() => {
    if (wasRunning && !running && endsAt) {
      finished = true;
      navigator.vibrate?.([200, 100, 200]);
      const timer = setTimeout(() => (finished = false), 900);
      wasRunning = running;
      return () => clearTimeout(timer);
    }
    wasRunning = running;
  });
</script>

<div class="pill" class:finished role="timer" aria-live="off">
  <span class="fill" style:transform="scaleX({progress})"></span>
  <button
    type="button"
    class="side"
    aria-label={t("strength_rest_restart")}
    onclick={onrestart}><RotateCcw size={20} /></button
  >
  {#if running}
    <button type="button" class="adjust" onclick={() => onadjust(-15)}
      >−15</button
    >
    <span class="clock">{formatClock(Math.ceil(left))}</span>
    <button type="button" class="adjust" onclick={() => onadjust(15)}
      >+15</button
    >
    <button
      type="button"
      class="side"
      aria-label={t("strength_rest_stop")}
      onclick={onstop}><Pause size={20} /></button
    >
  {:else}
    <span class="clock idle">{formatClock(defaultSeconds)}</span>
    <button
      type="button"
      class="side"
      aria-label={t("strength_rest_start")}
      onclick={onrestart}><Play size={20} /></button
    >
  {/if}
</div>

<style>
  .pill {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    height: 3.75rem;
    padding: 0 0.5rem;
    overflow: hidden;
    border-radius: 999px;
    background: var(--raised, var(--surface));
    border: 1px solid var(--border-strong);
    box-shadow: 0 10px 30px -12px rgb(0 0 0 / 0.45);
  }
  .fill {
    position: absolute;
    inset: 0;
    transform-origin: left;
    background: color-mix(in oklab, var(--accent) 24%, transparent);
    transition: transform 1s linear;
    pointer-events: none;
  }
  .side,
  .adjust {
    position: relative;
    display: grid;
    place-items: center;
    height: 2.75rem;
    min-width: 2.75rem;
    border-radius: 999px;
    color: var(--color-kumo-default);
  }
  .adjust {
    color: var(--color-kumo-subtle);
    font-variant-numeric: tabular-nums;
    font-size: 0.9375rem;
  }
  .clock {
    position: relative;
    flex: 1;
    text-align: center;
    font-size: 1.75rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  .idle {
    color: var(--color-kumo-subtle);
  }
  .finished {
    animation: pulse 900ms ease-out;
  }
  @keyframes pulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in oklab, var(--accent) 60%, transparent);
    }
    100% {
      box-shadow: 0 0 0 18px transparent;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
    .finished {
      animation: none;
    }
  }
</style>
