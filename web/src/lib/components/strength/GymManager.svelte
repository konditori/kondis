<script lang="ts">
  import { ArrowLeft, Check, Pencil, Plus } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Input } from "kumo-svelte/components/input";
  import { Radio } from "kumo-svelte/components/radio";
  import {
    gymName,
    gymsOf,
    replaceGym,
    saveGyms,
    unitName,
  } from "#lib/gyms.svelte.ts";
  import { t } from "#lib/i18n.ts";
  import {
    formatKg,
    newGym,
    uuid,
    type Gym,
    type WeightUnit,
  } from "#lib/strength.ts";
  import type { WorkoutStore } from "#lib/workout-store.svelte.ts";
  import GymEditor from "./GymEditor.svelte";

  /* Every gym, by unit, with the one in use for each: StrengthLog's plate profiles. */
  let {
    store,
    editing: initialEditing = null,
    heading = true,
    onback,
  }: {
    store: WorkoutStore;
    /** A gym to open at once, as from the calculator's Edit. */
    editing?: string | null;
    /** False inside a dialog that is already titled. */
    heading?: boolean;
    /** Shown as a back arrow when the list sits inside another view. */
    onback?: () => void;
  } = $props();

  const gyms = $derived(gymsOf(store));
  // svelte-ignore state_referenced_locally
  let editing = $state<string | null>(initialEditing);
  let name = $state("");
  let unit = $state<WeightUnit>("kg");
  let error = $state("");
  const open = $derived(gyms.find((gym) => gym.id === editing));

  async function save(next: Gym[]) {
    error = (await saveGyms(store, next)) ?? "";
  }

  function summary(gym: Gym): string {
    const u = t(gym.unit === "lb" ? "strength_unit_lb" : "strength_unit_kg");
    return `${t("strength_bar")} ${formatKg(gym.bar)} ${u} · ${gym.plates
      .map(({ weight }) => formatKg(weight))
      .join(" · ")}`;
  }

  function add(event: SubmitEvent) {
    event.preventDefault();
    const gym = {
      ...newGym(unit, uuid(), name.trim() || null),
      active: !gyms.some((one) => one.unit === unit),
    };
    name = "";
    void save([...gyms, gym]);
    editing = gym.id;
  }

  function done(changed: Gym) {
    editing = null;
    const before = gyms.find((gym) => gym.id === changed.id);
    if (before && JSON.stringify(before) !== JSON.stringify(changed))
      void save(replaceGym(gyms, changed));
  }
</script>

{#if open}
  <GymEditor
    gym={open}
    canDelete={gyms.filter((gym) => gym.unit === open.unit).length > 1}
    ondone={done}
    ondelete={() => {
      const id = open.id;
      editing = null;
      void save(gyms.filter((gym) => gym.id !== id));
    }}
  />
{:else}
  <div class="manager">
    {#if heading}<header class="head">
        {#if onback}<Button
            variant="ghost"
            shape="circle"
            aria-label={t("back")}
            onclick={onback}><ArrowLeft size={20} /></Button
          >{/if}
        <h2>{t("strength_gyms")}</h2>
      </header>{/if}
    <p class="hint">{t("strength_gyms_hint")}</p>

    {#each ["kg", "lb"] as const as group (group)}
      <section>
        <h3>{unitName(group)}</h3>
        <ul class="list">
          {#each gyms.filter((gym) => gym.unit === group) as gym (gym.id)}
            <li>
              <div class="text">
                <strong>{gymName(gym)}</strong>
                <span>{summary(gym)}</span>
              </div>
              {#if gym.active}
                <span class="in-use"
                  ><Check size={16} />{t("strength_gym_active")}</span
                >
              {:else}
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() =>
                    save(replaceGym(gyms, { ...gym, active: true }))}
                  >{t("strength_gym_use")}</Button
                >
              {/if}
              <Button
                variant="ghost"
                shape="square"
                size="sm"
                aria-label={`${t("strength_gym_edit")}: ${gymName(gym)}`}
                onclick={() => (editing = gym.id)}><Pencil size={16} /></Button
              >
            </li>
          {/each}
        </ul>
      </section>
    {/each}

    <form class="new" onsubmit={add}>
      <h3>{t("strength_gym_add")}</h3>
      <Input
        label={t("strength_gym_name")}
        placeholder={gymName({ name: null, unit })}
        bind:value={name}
      />
      <Radio
        legend={t("strength_plates_unit")}
        appearance="segmented"
        orientation="horizontal"
        bind:value={unit}
        options={[
          { value: "kg", label: unitName("kg") },
          { value: "lb", label: unitName("lb") },
        ]}
      />
      <div>
        <Button type="submit" variant="primary" icon={Plus}
          >{t("strength_gym_add")}</Button
        >
      </div>
    </form>
  </div>
{/if}
{#if error}<Banner variant="error" text={error} class="mt-4" />{/if}

<style>
  .manager {
    display: grid;
    gap: 1.25rem;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-left: -0.5rem;
  }
  h2 {
    font-size: 1.25rem;
    font-weight: 600;
  }
  h3 {
    margin-bottom: 0.5rem;
    font-size: 1rem;
    font-weight: 600;
  }
  .hint {
    color: var(--text-color-kumo-subtle);
  }
  .list {
    display: grid;
    border: 1px solid var(--color-kumo-hairline);
    border-radius: 0.75rem;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.625rem 0.5rem 0.625rem 0.875rem;
  }
  .list li + li {
    border-top: 1px solid var(--color-kumo-hairline);
  }
  .text {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .text span {
    overflow: hidden;
    color: var(--text-color-kumo-subtle);
    font-size: 0.875rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .in-use {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--color-kumo-success, var(--success));
    font-size: 0.875rem;
    font-weight: 600;
  }
  .new {
    display: grid;
    gap: 0.75rem;
    max-width: 24rem;
  }
</style>
