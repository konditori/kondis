<script lang="ts">
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { ChevronRight } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
  import {
    groupLabel,
    groupScopes,
    levelLabel,
    PERMISSION_LEVELS,
    resourceDescription,
    resourceLabel,
    type PermissionGroup,
  } from "#lib/permissions.ts";

  let {
    catalog,
    selected = $bindable([]),
  }: { catalog: PermissionGroup[]; selected?: string[] } = $props();

  const id = $props.id();
  // Groups the user hasn't toggled are open when they hold a selection, so the defaults are visible.
  let toggled = $state<Record<string, boolean>>({});
  const isOpen = (group: PermissionGroup) =>
    toggled[group.id] ??
    groupScopes(group).some((scope) => selected.includes(scope));
  const total = $derived(catalog.flatMap(groupScopes).length);

  // Keep groups where they are while the selection changes under them.
  const pinGroups = () => {
    for (const group of catalog) toggled[group.id] = isOpen(group);
  };

  function toggle(scope: string, checked: boolean) {
    pinGroups();
    selected = checked
      ? [...new Set([...selected, scope])]
      : selected.filter((value) => value !== scope);
  }
</script>

<div class="grid gap-3" role="group" aria-labelledby={`${id}-label`}>
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <span id={`${id}-label`} class="text-base font-medium"
      >{t("permissions")}</span
    >
    <div class="flex items-baseline gap-3 text-base text-kumo-subtle">
      <span class="tabular-nums" aria-live="polite"
        >{t("permissions_selected", {
          count: selected.length,
          total,
        })}</span
      >
      {#if selected.length > 0}
        <button
          type="button"
          class="rounded-sm font-medium text-kumo-link hover:underline focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none"
          onclick={() => {
            pinGroups();
            selected = [];
          }}>{t("permissions_clear")}</button
        >
      {/if}
    </div>
  </div>
  <p class="text-base text-kumo-subtle">{t("permissions_description")}</p>

  <div
    class="divide-y divide-kumo-hairline overflow-hidden rounded-lg border border-kumo-hairline"
  >
    {#each catalog as group (group.id)}
      {@const scopes = groupScopes(group)}
      {@const count = scopes.filter((scope) => selected.includes(scope)).length}
      {@const panel = `${id}-${group.id}`}
      {@const open = isOpen(group)}
      <div>
        <button
          type="button"
          class={[
            "flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-kumo-tint focus-visible:ring-2 focus-visible:ring-kumo-brand focus-visible:outline-none focus-visible:ring-inset",
            open && "bg-kumo-tint",
          ]}
          aria-expanded={open}
          aria-controls={panel}
          onclick={() => {
            toggled[group.id] = !open;
          }}
        >
          <ChevronRight
            size={16}
            aria-hidden="true"
            class={`shrink-0 text-kumo-subtle motion-safe:transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span class="flex-1 text-base font-semibold"
            >{groupLabel(group.id)}</span
          >
          <span
            class={[
              "rounded-md border px-2 py-0.5 text-sm tabular-nums",
              count > 0
                ? "border-kumo-line font-medium text-kumo-default"
                : "border-kumo-hairline text-kumo-subtle",
            ]}>{count}/{scopes.length}</span
          >
        </button>

        {#if open}
          <ul id={panel} class="divide-y divide-kumo-hairline">
            {#each group.resources as resource (resource.id)}
              <!-- Name and checkboxes share a line and the description runs underneath; phones stack all three. -->
              <li
                class="grid gap-x-6 gap-y-1.5 py-3 pr-4 pl-4 [grid-template-areas:'name'_'description'_'levels'] sm:grid-cols-[minmax(0,1fr)_auto] sm:pl-11 sm:[grid-template-areas:'name_levels'_'description_description']"
              >
                <span class="text-base font-medium [grid-area:name]"
                  >{resourceLabel(resource.id)}</span
                >
                <span
                  class="max-w-prose text-sm text-kumo-subtle [grid-area:description]"
                  >{resourceDescription(resource.id)}</span
                >
                <!-- Fixed columns, so Read, Edit and Delete line up down the whole list. -->
                <div
                  class="grid grid-cols-[repeat(3,minmax(0,6rem))] items-center [grid-area:levels]"
                >
                  {#each PERMISSION_LEVELS as level (level)}
                    {@const scope = resource.levels[level]}
                    {#if scope}
                      <Checkbox
                        label={levelLabel(level)}
                        aria-label={t("permission_summary", {
                          resource: resourceLabel(resource.id),
                          levels: levelLabel(level),
                        })}
                        value={scope}
                        checked={selected.includes(scope)}
                        onCheckedChange={(checked) => toggle(scope, checked)}
                      />
                    {:else}
                      <span aria-hidden="true"></span>
                    {/if}
                  {/each}
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/each}
  </div>
</div>
