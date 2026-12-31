<script lang="ts">
  import { onMount } from "svelte";
  import { observeTheme, type ThemePreference } from "./preference";
  import "./theme-picker.css";

  let {
    label = "Appearance",
    system = "System",
    light = "Light",
    dark = "Dark",
  }: {
    label?: string;
    system?: string;
    light?: string;
    dark?: string;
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
  class="appearance-picker"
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
