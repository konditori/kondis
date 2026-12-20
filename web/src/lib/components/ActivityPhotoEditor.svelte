<script lang="ts">
  import { ArrowDown, ArrowUp, GripVertical, X } from "@lucide/svelte";
  import { flip } from "svelte/animate";
  import { Button } from "kumo-svelte/components/button";
  import type { ActivityImage } from "#lib/types.ts";
  import { t } from "#lib/i18n.ts";
  import { moved } from "#lib/photo-edits.ts";
  import { isVideo, posterUrl } from "#lib/video.ts";
  import VideoDurationPill from "#lib/components/VideoDurationPill.svelte";

  /*
  The activity editor's photos: the ones the athlete keeps, in order, the cover first. A photo moves by
  dragging its row, or with the arrow buttons; the cross removes it. Nothing reaches the server until the
  editor is saved, so Cancel brings every photo back.
  */
  let {
    photos = $bindable(),
    hadPhotos,
    disabled = false,
  }: {
    photos: ActivityImage[];
    hadPhotos: boolean;
    disabled?: boolean;
  } = $props();

  // The photo being dragged, and the announcement for the last move.
  let draggingId = $state<string | null>(null);
  let announcement = $state("");

  function move(from: number, to: number) {
    if (to < 0 || to >= photos.length || from === to) return;
    photos = moved(photos, from, to);
    announcement = t("photo_moved", { current: to + 1, total: photos.length });
  }

  function remove(id: string) {
    photos = photos.filter((photo) => photo.id !== id);
  }

  function dragStart(event: DragEvent, id: string) {
    draggingId = id;
    event.dataTransfer?.setData("text/plain", id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  // The dragged photo takes the place of the one under the pointer, so the list shows where it will land.
  function dragOver(event: DragEvent, index: number) {
    if (draggingId === null) return;
    event.preventDefault();
    const from = photos.findIndex((photo) => photo.id === draggingId);
    if (from !== -1 && from !== index) move(from, index);
  }
</script>

<fieldset class="grid gap-2" {disabled} data-testid="activity-photo-editor">
  <legend class="mb-1 text-base font-medium">
    {photos.some(isVideo) ? t("photos_and_videos") : t("photos")}
  </legend>
  <p class="text-base text-kumo-subtle">
    {photos.length === 0 && hadPhotos
      ? t("photo_editor_all_removed")
      : t("photo_editor_cover_hint")}
  </p>
  {#if photos.length > 0}
    <ol class="grid gap-2" aria-label={t("activity_photos")}>
      {#each photos as photo, index (photo.id)}
        <li
          animate:flip={{ duration: 160 }}
          class={[
            "flex items-center gap-3 rounded-lg bg-kumo-base p-2 ring ring-kumo-line",
            draggingId === photo.id && "opacity-60 ring-kumo-focus",
          ]}
          draggable={!disabled}
          ondragstart={(event) => dragStart(event, photo.id)}
          ondragover={(event) => dragOver(event, index)}
          ondrop={(event) => event.preventDefault()}
          ondragend={() => (draggingId = null)}
          data-testid="activity-photo-row"
        >
          <span
            class="flex cursor-grab text-kumo-subtle active:cursor-grabbing"
            aria-hidden="true"><GripVertical size={18} /></span
          >
          <span
            class="relative h-18 w-28 shrink-0 overflow-hidden rounded-md bg-kumo-fill"
          >
            <img
              class="size-full object-cover"
              src={isVideo(photo)
                ? (photo.thumbnail ?? photo.preview)
                : (photo.thumbnail ?? posterUrl(photo))}
              alt={t(isVideo(photo) ? "video_of" : "photo_of", {
                current: index + 1,
                total: photos.length,
              })}
              draggable="false"
            />
            {#if isVideo(photo)}
              <VideoDurationPill durationMs={photo.durationMs} small />
            {/if}
            {#if index === 0}
              <span
                class="absolute top-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-sm font-medium text-white"
                >{t("photo_cover")}</span
              >
            {/if}
          </span>
          <span class="min-w-0 flex-1 truncate text-base text-kumo-subtle"
            >{photo.caption ?? ""}</span
          >
          <Button
            shape="square"
            variant="ghost"
            icon={ArrowUp}
            aria-label={t("move_photo_up")}
            disabled={disabled || index === 0}
            onclick={() => move(index, index - 1)}
          />
          <Button
            shape="square"
            variant="ghost"
            icon={ArrowDown}
            aria-label={t("move_photo_down")}
            disabled={disabled || index === photos.length - 1}
            onclick={() => move(index, index + 1)}
          />
          <Button
            shape="square"
            variant="ghost"
            icon={X}
            aria-label={isVideo(photo)
              ? t("remove_video_number", { current: index + 1 })
              : t("remove_photo", { current: index + 1 })}
            {disabled}
            onclick={() => remove(photo.id)}
            data-testid="activity-photo-remove"
          />
        </li>
      {/each}
    </ol>
  {/if}
  <p class="sr-only" aria-live="polite">{announcement}</p>
</fieldset>
