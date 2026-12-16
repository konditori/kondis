<script lang="ts">
  import { onMount } from "svelte";
  import { observeTheme, type ThemePreference } from "./preference";

  let {
    label = "Appearance",
    system = "System",
    light = "Light",
    dark = "Dark",
    class: className = "",
  }: {
    label?: string;
    system?: string;
    light?: string;
    dark?: string;
    class?: string;
  } = $props();

  const id = $props.id();
  const name = `appearance-${id}`;
  let preference = $state<ThemePreference>("system");
  // What "system" currently resolves to, shown on the monitor's screen.
  let resolved = $state<"light" | "dark">("light");
  // The thumb only slides after the stored preference has been applied, so a
  // saved choice does not animate in on page load.
  let animate = $state(false);
  let controller: ReturnType<typeof observeTheme> | undefined;

  const options = $derived([
    { value: "system", text: system },
    { value: "light", text: light },
    { value: "dark", text: dark },
  ] as const);
  const index = $derived(options.findIndex((o) => o.value === preference));

  onMount(() => {
    controller = observeTheme((next) => {
      preference = next;
      resolved =
        document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    });
    const frame = requestAnimationFrame(() => (animate = true));
    return () => {
      cancelAnimationFrame(frame);
      controller?.destroy();
    };
  });
</script>

<div
  class={`appearance-picker ${className}`}
  class:animate
  role="radiogroup"
  aria-label={label}
  style:--index={index}
>
  <span class="thumb" aria-hidden="true"></span>
  {#each options as option (option.value)}
    <label class="segment" title={option.text}>
      <input
        type="radio"
        {name}
        value={option.value}
        checked={preference === option.value}
        onchange={() => controller?.set(option.value)}
      />
      <span class="text">{option.text}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {#if option.value === "system"}
          <rect
            class="screen"
            class:lit={resolved === "dark"}
            x="5"
            y="6"
            width="14"
            height="8"
            rx="0.5"
          />
          <rect x="2.75" y="3.75" width="18.5" height="12.5" rx="2" />
          <path d="M8 20.25h8M12 16.25v4" />
        {:else if option.value === "light"}
          <circle cx="12" cy="12" r="3.75" />
          <path
            d="M12 2.5v1.75m0 15.5v1.75M2.5 12h1.75m15.5 0h1.75M5.3 5.3l1.25 1.25m10.9 10.9 1.25 1.25M5.3 18.7l1.25-1.25m10.9-10.9 1.25-1.25"
          />
        {:else}
          <path
            d="M12 3.25a6.25 6.25 0 0 0 8.75 8.75A8.75 8.75 0 1 1 12 3.25Z"
          />
        {/if}
      </svg>
    </label>
  {/each}
</div>

<style>
  .appearance-picker {
    --segment: 30px;
    --inset: 2px;
    position: relative;
    display: inline-grid;
    grid-auto-flow: column;
    grid-auto-columns: var(--segment);
    flex-shrink: 0;
    height: 36px;
    padding: var(--inset);
    background: var(--surface-muted);
    border: 1px solid var(--border);
    /* Outer radius = thumb radius + inset, so the corners nest evenly. */
    border-radius: calc(var(--radius) + var(--inset));
  }

  .thumb {
    position: absolute;
    top: var(--inset);
    bottom: var(--inset);
    left: var(--inset);
    width: var(--segment);
    background: var(--raised);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 1px 2px var(--shadow);
    transform: translateX(calc(var(--index) * 100%));
  }
  .animate .thumb {
    transition: transform 200ms cubic-bezier(0.3, 0.7, 0.4, 1);
  }

  .segment {
    position: relative;
    display: grid;
    place-items: center;
    border-radius: var(--radius);
    color: var(--text-muted);
    cursor: pointer;
    transition: color 120ms ease;
  }
  .segment:hover,
  .segment:has(input:checked) {
    color: var(--text);
  }
  .segment:has(input:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }

  /* The native radio covers its segment, invisible, so it takes the click. */
  input {
    position: absolute;
    inset: 0;
    z-index: 1;
    margin: 0;
    opacity: 0;
    cursor: pointer;
    appearance: none;
  }
  .text {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  svg {
    width: 17px;
    height: 17px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .screen {
    stroke: none;
    fill: currentColor;
    opacity: 0;
    transition: opacity 200ms ease;
  }
  .screen.lit {
    opacity: 0.3;
  }

  @media (max-width: 420px) {
    .appearance-picker {
      --segment: 28px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .animate .thumb,
    .segment,
    .screen {
      transition: none;
    }
  }
</style>
