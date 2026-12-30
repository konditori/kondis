<script lang="ts">
  import { DropdownMenu } from "kumo-svelte/components/dropdown-menu";
  import { flushSync, type Snippet } from "svelte";
  import MenuTriggerProps from "./MenuTriggerProps.svelte";
  import { roundButton } from "./round-button.ts";

  let {
    label,
    open,
    onOpenChange,
    class: className,
    children,
  }: {
    label: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    class: string;
    /** What is in the menu. */
    children: Snippet;
  } = $props();

  type Handlers = Record<string, ((event: Event) => void) | undefined>;

  /*
  A closed menu is some 40 components, and a long workout has a hundred menus: they took most of the time until the page
  worked. So a menu is made when its button is first pressed. The button stays the same element, and takes over the
  attributes and handlers of the menu's own trigger.
  */
  let made = $state(false);
  let trigger = $state.raw<Record<string | symbol, unknown>>();

  /** Makes the menu, and leaves it to the menu's trigger what the event does. */
  const first = (handler: string) => (event: Event) => {
    flushSync(() => (made = true));
    (trigger as Handlers | undefined)?.[handler]?.(event);
  };
  const standIn = {
    type: "button",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    "data-state": "closed",
    // A finger opens the menu when it lifts, so the menu is ready by then.
    onpointerdown: first("onpointerdown"),
    onpointerup: first("onpointerup"),
    onkeydown: first("onkeydown"),
    onclick: first("onclick"),
  } as const;
</script>

<button
  {...trigger ?? standIn}
  class="{roundButton} menu-button"
  aria-label={label}
  ><svg
    aria-hidden="true"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    ><circle cx="12" cy="12" r="1" /><circle cx="12" cy="5" r="1" /><circle
      cx="12"
      cy="19"
      r="1"
    /></svg
  ></button
>
{#if made}
  <DropdownMenu {open} {onOpenChange}>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <MenuTriggerProps {props} onprops={(props) => (trigger = props)} />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content side="bottom" align="end" class={className}>
      {@render children()}
    </DropdownMenu.Content>
  </DropdownMenu>
{/if}
