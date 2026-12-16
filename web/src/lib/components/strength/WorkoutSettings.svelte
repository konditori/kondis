<script lang="ts">
  import {
    liveActivityControllerShare,
    strengthControllerUpdatePreferences,
    type StrengthPreferencesDtoOutput,
  } from "@kondis/sdk/effect";
  import { Button } from "kumo-svelte/components/button";
  import { ClipboardText } from "kumo-svelte/components/clipboard-text";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { Input } from "kumo-svelte/components/input";
  import { Switch } from "kumo-svelte/components/switch";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";
  import type { WorkoutStore } from "#lib/workout-store.svelte.ts";
  import { Warehouse } from "@lucide/svelte";
  import GymManager from "./GymManager.svelte";

  let { store, onclose }: { store: WorkoutStore; onclose: () => void } =
    $props();
  let open = $state(true);
  // svelte-ignore state_referenced_locally
  let name = $state(store.workout.name);
  // svelte-ignore state_referenced_locally
  let preferences = $state<StrengthPreferencesDtoOutput>(
    $state.snapshot(
      store.doc.context.preferences,
    ) as StrengthPreferencesDtoOutput,
  );
  let busy = $state(false);
  let error = $state("");
  let link = $state("");
  let gyms = $state(false);

  /* Settings switches take the app's accent, as the rest of its controls do. */
  const accent = (on: boolean) =>
    on
      ? "bg-kumo-brand ring-kumo-brand dark:bg-kumo-brand dark:ring-kumo-brand"
      : "";

  function close() {
    open = false;
    onclose();
  }

  async function save() {
    if (!name.trim() || busy) return;
    busy = true;
    error = "";
    try {
      const {
        restTimer,
        defaultRestSeconds,
        autoStartRest,
        keepScreenOn,
        shareLive,
      } = preferences;
      const updated = await runRequest(
        strengthControllerUpdatePreferences(
          {
            strengthPreferencesUpdateDto: {
              restTimer,
              defaultRestSeconds,
              autoStartRest,
              keepScreenOn,
              shareLive,
            },
          },
          getSdkRequestOptions(),
        ),
      );
      store.doc.context.preferences =
        updated as typeof store.doc.context.preferences;
      if (name.trim() !== store.workout.name) store.rename(name.trim());
      close();
    } catch {
      error = t("could_not_save_preferences");
    } finally {
      busy = false;
    }
  }

  async function share() {
    const id = store.workout.liveActivityId;
    if (!id || busy) return;
    busy = true;
    error = "";
    try {
      const result = await runRequest(
        liveActivityControllerShare({ id }, getSdkRequestOptions()),
      );
      link = `${location.origin}/live/${result.token}`;
      await navigator.clipboard?.writeText(link).catch(() => {});
    } catch {
      error = t("could_not_create_share_link");
    } finally {
      busy = false;
    }
  }
</script>

{#snippet toggle(
  id: string,
  label: string,
  hint: string | undefined,
  checked: boolean,
  set: (on: boolean) => void,
)}
  <div class="flex items-center justify-between gap-3">
    <label for={id} class="grid cursor-pointer"
      >{label}{#if hint}<span class="text-xs text-kumo-subtle">{hint}</span
        >{/if}</label
    >
    <Switch
      {id}
      aria-label={label}
      {checked}
      class={accent(checked)}
      onCheckedChange={set}
    />
  </div>
{/snippet}

<Dialog
  bind:open
  title={t("strength_workout_settings")}
  disablePointerDismissal
  onOpenChange={(next: boolean) => {
    if (!next) onclose();
  }}
  class="p-5"
>
  <form
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <Input label={t("name")} required maxlength={100} bind:value={name} />
    {@render toggle(
      "settings-rest-timer",
      t("strength_rest_timer"),
      t("strength_rest_timer_hint"),
      preferences.restTimer,
      (on) => (preferences.restTimer = on),
    )}
    {#if preferences.restTimer}
      <div class="flex items-center justify-between gap-3">
        <label for="settings-rest-seconds">{t("strength_rest_edit")} (s)</label>
        <Input
          id="settings-rest-seconds"
          class="w-24 text-right tabular-nums"
          type="number"
          min={0}
          max={3600}
          required
          value={preferences.defaultRestSeconds}
          onValueChange={(value: string) =>
            (preferences.defaultRestSeconds = Number(value))}
        />
      </div>
      {@render toggle(
        "settings-auto-start",
        t("strength_auto_start_rest"),
        undefined,
        preferences.autoStartRest,
        (on) => (preferences.autoStartRest = on),
      )}
    {/if}
    {@render toggle(
      "settings-keep-screen-on",
      t("strength_keep_screen_on"),
      undefined,
      preferences.keepScreenOn,
      (on) => (preferences.keepScreenOn = on),
    )}
    {@render toggle(
      "settings-share-live",
      t("strength_share_followers"),
      undefined,
      preferences.shareLive,
      (on) => (preferences.shareLive = on),
    )}
    <div class="flex items-center justify-between gap-3">
      <span class="grid"
        >{t("strength_gyms")}<span class="text-xs text-kumo-subtle"
          >{t("strength_plates_setup")}</span
        ></span
      >
      <Button variant="secondary" icon={Warehouse} onclick={() => (gyms = true)}
        >{t("edit")}</Button
      >
    </div>
    {#if store.workout.liveActivityId && !link}
      <Button
        variant="secondary"
        class="justify-self-start"
        onclick={share}
        disabled={busy}>{t("share_live")}</Button
      >
    {/if}
    {#if link}
      <ClipboardText
        class="w-full"
        text={link}
        tooltip={{
          text: t("copy_to_clipboard"),
          copiedText: t("copied_to_clipboard"),
        }}
        labels={{ copyAction: t("copy_to_clipboard") }}
      />
    {/if}
    {#if error}<p role="alert" class="text-kumo-danger">{error}</p>{/if}
    <div class="flex justify-end gap-2">
      <Button variant="ghost" onclick={close}>{t("close")}</Button>
      <Button type="submit" variant="primary" loading={busy} disabled={busy}
        >{t("common_save")}</Button
      >
    </div>
  </form>
</Dialog>

{#if gyms}
  <Dialog
    open
    title={t("strength_gyms")}
    onOpenChange={(next: boolean) => {
      if (!next) gyms = false;
    }}
    class="gyms-dialog p-5"
  >
    <GymManager {store} heading={false} />
  </Dialog>
{/if}

<style>
  :global(.gyms-dialog) {
    width: min(38rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 4rem);
    overflow-y: auto;
  }
</style>
