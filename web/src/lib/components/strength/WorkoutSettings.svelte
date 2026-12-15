<script lang="ts">
  import {
    liveActivityControllerShare,
    strengthControllerUpdatePreferences,
    type StrengthPreferencesDtoOutput,
  } from "@kondis/sdk/effect";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";
  import type { WorkoutStore } from "#lib/workout-store.svelte.ts";

  let { store, onclose }: { store: WorkoutStore; onclose: () => void } =
    $props();
  let dialog: HTMLDialogElement;
  let name = $state("");
  let preferences = $state<StrengthPreferencesDtoOutput>();
  let busy = $state(false);
  let error = $state("");
  let link = $state("");

  function initialize(node: HTMLDialogElement) {
    name = store.workout.name;
    preferences = $state.snapshot(
      store.doc.context.preferences,
    ) as StrengthPreferencesDtoOutput;
    node.showModal();
  }

  async function save() {
    if (!preferences || !name.trim() || busy) return;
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
      dialog.close();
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

<dialog
  bind:this={dialog}
  use:initialize
  {onclose}
  aria-label={t("strength_workout_settings")}
  class="m-auto w-[min(94vw,28rem)] rounded-xl border border-kumo-line bg-kumo-base p-4 text-kumo-default backdrop:bg-black/50"
>
  {#if preferences}
    <form
      class="grid gap-3"
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 class="text-xl font-semibold">{t("strength_workout_settings")}</h2>
      <label class="grid gap-1"
        >{t("name")}<input
          class="rounded-lg border border-kumo-line px-2 py-1.5"
          required
          maxlength="100"
          bind:value={name}
        /></label
      >
      <label class="flex items-center justify-between gap-2"
        ><span class="grid"
          >{t("strength_rest_timer")}<span class="text-xs text-kumo-subtle"
            >{t("strength_rest_timer_hint")}</span
          ></span
        ><input type="checkbox" bind:checked={preferences.restTimer} /></label
      >
      {#if preferences.restTimer}
        <label class="flex items-center justify-between gap-2"
          >{t("strength_rest_edit")} (s)<input
            class="w-20 rounded-lg border border-kumo-line px-2 py-1.5"
            type="number"
            min="0"
            max="3600"
            required
            bind:value={preferences.defaultRestSeconds}
          /></label
        >
        <label class="flex items-center justify-between gap-2"
          >{t("strength_auto_start_rest")}<input
            type="checkbox"
            bind:checked={preferences.autoStartRest}
          /></label
        >
      {/if}
      <label class="flex items-center justify-between gap-2"
        >{t("strength_keep_screen_on")}<input
          type="checkbox"
          bind:checked={preferences.keepScreenOn}
        /></label
      >
      <label class="flex items-center justify-between gap-2"
        >{t("strength_share_followers")}<input
          type="checkbox"
          bind:checked={preferences.shareLive}
        /></label
      >
      {#if store.workout.liveActivityId}<button
          type="button"
          class="justify-self-start text-kumo-link"
          onclick={share}
          disabled={busy}>{t("share_live")}</button
        >{/if}
      {#if link}<input
          class="w-full rounded-lg border border-kumo-line p-2 text-sm"
          value={link}
          aria-label={t("share_live")}
          readonly
        />{/if}
      {#if error}<p role="alert" class="text-kumo-danger">{error}</p>{/if}
      <div class="flex justify-end gap-3">
        <button
          type="button"
          class="text-kumo-subtle"
          onclick={() => dialog.close()}>{t("close")}</button
        >
        <button
          type="submit"
          class="rounded-lg bg-kumo-brand px-3 py-2 font-semibold text-white"
          disabled={busy}>{t("common_save")}</button
        >
      </div>
    </form>
  {/if}
</dialog>
