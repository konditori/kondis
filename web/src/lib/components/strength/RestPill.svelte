<script lang="ts">
  import { Pause, Play, RotateCcw } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { Input } from "kumo-svelte/components/input";
  import { t } from "#lib/i18n.ts";
  import { formatClock } from "#lib/strength.ts";

  let {
    startedAt,
    endsAt,
    now,
    defaultSeconds,
    onrestart,
    onset,
    onstop,
  }: {
    startedAt: string | null;
    endsAt: string | null;
    now: number;
    defaultSeconds: number;
    onrestart: () => void;
    onset: (seconds: number) => void;
    onstop: () => void;
  } = $props();

  const total = $derived(
    startedAt && endsAt
      ? (new Date(endsAt).getTime() - new Date(startedAt).getTime()) / 1000
      : defaultSeconds,
  );
  const left = $derived(
    endsAt ? Math.min(total, (new Date(endsAt).getTime() - now) / 1000) : 0,
  );
  const running = $derived(endsAt !== null && left > 0);
  const progress = $derived(running ? Math.min(1, 1 - left / total) : 0);
  let editing = $state(false);
  let time = $state("");
  let audio: AudioContext | undefined;

  function primeAudio() {
    if (typeof AudioContext !== "undefined") {
      audio ??= new AudioContext();
      void audio.resume().catch(() => {});
    }
  }

  function alertRestEnded() {
    navigator.vibrate?.([200, 100, 200]);
    if (
      document.hidden &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      void navigator.serviceWorker
        ?.getRegistration()
        .then((registration) => {
          if (registration)
            return registration.showNotification(t("strength_rest_over"), {
              tag: "kondis-rest",
            });
          new Notification(t("strength_rest_over"), { tag: "kondis-rest" });
        })
        .catch(() => {});
    } else if (audio?.state === "running") {
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.value = 660;
      gain.gain.setValueAtTime(0.1, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.3);
      tone.connect(gain).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + 0.3);
    }
  }

  function applyTime() {
    const parts = time.trim().split(":").map(Number);
    if (!parts.every((part) => Number.isInteger(part) && part >= 0)) return;
    const seconds = parts.reduce((value, part) => value * 60 + part, 0);
    onset(Math.min(3600, seconds));
    editing = false;
  }

  // One pulse and a buzz when rest runs out.
  let finished = $state(false);
  let wasRunning = false;
  $effect(() => {
    if (wasRunning && !running && endsAt) {
      finished = true;
      alertRestEnded();
      const timer = setTimeout(() => (finished = false), 900);
      wasRunning = running;
      return () => {
        clearTimeout(timer);
        finished = false;
      };
    }
    wasRunning = running;
  });
</script>

<div class="pill" class:finished role="timer" aria-live="off">
  <span class="fill" style:transform="scaleX({progress})"></span>
  <Button
    variant="ghost"
    shape="circle"
    size="lg"
    class="side"
    aria-label={t("strength_rest_restart")}
    onclick={() => {
      primeAudio();
      onrestart();
    }}><RotateCcw size={20} /></Button
  >
  <button
    type="button"
    class="clock"
    class:idle={!running}
    aria-label={t("strength_rest_edit")}
    onclick={() => {
      primeAudio();
      time = formatClock(running ? Math.ceil(left) : defaultSeconds);
      editing = true;
    }}
  >
    {formatClock(running ? Math.ceil(left) : defaultSeconds)}
  </button>
  {#if running}
    <Button
      variant="ghost"
      shape="circle"
      size="lg"
      class="side"
      aria-label={t("strength_rest_stop")}
      onclick={onstop}><Pause size={20} /></Button
    >
  {:else}
    <Button
      variant="ghost"
      shape="circle"
      size="lg"
      class="side"
      aria-label={t("strength_rest_start")}
      onclick={() => {
        primeAudio();
        onrestart();
      }}><Play size={20} /></Button
    >
  {/if}
</div>

<Dialog
  bind:open={editing}
  title={t("strength_rest_edit")}
  disablePointerDismissal
  class="p-5"
>
  <form
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      applyTime();
    }}
  >
    <div class="flex items-center justify-between gap-2">
      {#snippet adjust(delta: number)}
        <Button
          variant="secondary"
          shape="circle"
          size="lg"
          class="size-12 shrink-0 tabular-nums"
          onclick={() => {
            const current = time
              .split(":")
              .map(Number)
              .reduce((total, part) => total * 60 + part, 0);
            time = formatClock(
              Math.max(0, Math.min(3600, (current || 0) + delta)),
            );
          }}>{delta < 0 ? "−30" : "+30"}</Button
        >
      {/snippet}
      {@render adjust(-30)}
      <Input
        class="h-auto min-w-0 flex-1 bg-transparent py-1 text-center text-5xl font-semibold tabular-nums ring-0"
        aria-label={t("strength_rest_edit")}
        bind:value={time}
        inputmode="numeric"
      />
      {@render adjust(30)}
    </div>
    <div class="grid grid-cols-2 gap-3">
      <Button
        variant="secondary"
        size="lg"
        class="w-full justify-center"
        onclick={() => (editing = false)}>{t("close")}</Button
      >
      <Button
        type="submit"
        variant="primary"
        size="lg"
        class="w-full justify-center">{t("done")}</Button
      >
    </div>
    {#if typeof Notification !== "undefined" && Notification.permission === "default"}
      <Button
        variant="ghost"
        class="justify-self-center text-kumo-link"
        onclick={() => void Notification.requestPermission()}
        >{t("strength_rest_enable_notification")}</Button
      >
    {/if}
  </form>
</Dialog>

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
  .pill :global(.side) {
    position: relative;
    width: 2.75rem;
    height: 2.75rem;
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
    color: var(--text-color-kumo-subtle);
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
