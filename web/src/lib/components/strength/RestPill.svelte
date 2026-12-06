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
  let sheet: HTMLDialogElement;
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
    sheet.close();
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
    onclick={() => {
      primeAudio();
      onrestart();
    }}><RotateCcw size={20} /></button
  >
  <button
    type="button"
    class="clock"
    class:idle={!running}
    aria-label={t("strength_rest_edit")}
    onclick={() => {
      primeAudio();
      time = formatClock(running ? Math.ceil(left) : defaultSeconds);
      sheet.showModal();
    }}
  >
    {formatClock(running ? Math.ceil(left) : defaultSeconds)}
  </button>
  {#if running}
    <button
      type="button"
      class="side"
      aria-label={t("strength_rest_stop")}
      onclick={onstop}><Pause size={20} /></button
    >
  {:else}
    <button
      type="button"
      class="side"
      aria-label={t("strength_rest_start")}
      onclick={() => {
        primeAudio();
        onrestart();
      }}><Play size={20} /></button
    >
  {/if}
</div>

<dialog bind:this={sheet} class="sheet" aria-label={t("strength_rest_edit")}>
  <form
    class="grid gap-3"
    onsubmit={(event) => {
      event.preventDefault();
      applyTime();
    }}
  >
    <h2 class="text-xl font-semibold">{t("strength_rest_edit")}</h2>
    <div class="flex items-center justify-between gap-2">
      {#snippet adjust(delta: number)}
        <button
          type="button"
          class="side border border-kumo-hairline"
          onclick={() => {
            const current = time
              .split(":")
              .map(Number)
              .reduce((total, part) => total * 60 + part, 0);
            time = formatClock(
              Math.max(0, Math.min(3600, (current || 0) + delta)),
            );
          }}>{delta < 0 ? "−30" : "+30"}</button
        >
      {/snippet}
      {@render adjust(-30)}
      <input
        class="min-w-0 flex-1 text-center text-5xl font-semibold tabular-nums"
        aria-label={t("strength_rest_edit")}
        bind:value={time}
        inputmode="numeric"
      />
      {@render adjust(30)}
    </div>
    <div class="grid grid-cols-2 gap-3">
      <button type="button" class="side" onclick={() => sheet.close()}
        >{t("close")}</button
      >
      <button
        type="submit"
        class="side bg-signal font-semibold text-kumo-inverse"
        >{t("done")}</button
      >
    </div>
    {#if typeof Notification !== "undefined" && Notification.permission === "default"}
      <button
        type="button"
        class="py-2 text-sm text-kumo-link"
        onclick={() => void Notification.requestPermission()}
        >{t("strength_rest_enable_notification")}</button
      >
    {/if}
  </form>
</dialog>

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
  .side {
    position: relative;
    display: grid;
    place-items: center;
    height: 2.75rem;
    min-width: 2.75rem;
    border-radius: 999px;
    color: var(--color-kumo-default);
  }
  .sheet {
    width: min(100%, 28rem);
    margin: auto;
    padding: 1.25rem;
    border-radius: 1rem;
    background: var(--color-kumo-base);
    color: var(--color-kumo-default);
  }
  .sheet::backdrop {
    background: rgb(0 0 0 / 0.45);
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
