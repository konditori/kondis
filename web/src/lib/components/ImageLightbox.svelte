<script lang="ts">
  import { ChevronLeft, ChevronRight, X } from "@lucide/svelte";
  import { onDestroy } from "svelte";
  import type { ActivityImage } from "#lib/types.ts";
  import { t } from "#lib/i18n.ts";

  let {
    images,
    initialIndex,
    onClose,
  }: {
    images: ActivityImage[];
    initialIndex: number;
    onClose: () => void;
  } = $props();
  let currentIndex = $state(0);
  $effect(() => {
    currentIndex = Math.min(initialIndex, Math.max(0, images.length - 1));
  });
  const image = $derived(images[currentIndex]);
  const imageUrl = $derived(
    image?.original ?? image?.preview ?? image?.thumbnail,
  );

  let dialog = $state<HTMLDialogElement>();
  $effect(() => {
    if (dialog && imageUrl && !dialog.open) dialog.showModal();
  });
  onDestroy(() => dialog?.close());

  function close() {
    dialog?.close();
    onClose();
  }
  function handleKeydown(event: KeyboardEvent) {
    if (!["Escape", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") close();
    if (event.key === "ArrowLeft")
      currentIndex = (currentIndex - 1 + images.length) % images.length;
    if (event.key === "ArrowRight")
      currentIndex = (currentIndex + 1) % images.length;
  }

  $effect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  });
</script>

{#if imageUrl}
  <dialog
    bind:this={dialog}
    class="image-lightbox fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-black/92 p-0 text-white outline-none backdrop:bg-black/40"
    tabindex="-1"
    aria-label={image?.caption ?? t("activity_image")}
    onclick={(event) => {
      if (event.target === event.currentTarget) close();
    }}
    onkeydown={handleKeydown}
    oncancel={(event) => {
      event.preventDefault();
      close();
    }}
  >
    <div
      class="pointer-events-none grid size-full grid-rows-[minmax(0,1fr)_auto] place-items-center gap-3 p-4 sm:p-10"
    >
      <img
        class="pointer-events-auto max-h-full max-w-full rounded-md object-contain"
        src={imageUrl}
        alt={image?.caption ?? t("activity_photo")}
        width={image?.width ?? undefined}
        height={image?.height ?? undefined}
      />
      <div class="flex flex-col items-center gap-1 text-center">
        {#if images.length > 1}<span
            class="text-base text-white/70 tabular-nums"
            >{currentIndex + 1} / {images.length}</span
          >{/if}
        {#if image?.caption}<p class="max-w-prose text-base">
            {image.caption}
          </p>{/if}
      </div>
    </div>
    <button
      class="absolute top-4 right-4 grid size-10 place-items-center rounded-full bg-white/10 hover:bg-white/20"
      type="button"
      aria-label={t("close_image_viewer")}
      onclick={close}
    >
      <X size={20} />
    </button>
    {#if images.length > 1}
      <button
        class="absolute top-1/2 left-3 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:left-6"
        type="button"
        aria-label={t("previous_image")}
        onclick={() =>
          (currentIndex = (currentIndex - 1 + images.length) % images.length)}
      >
        <ChevronLeft size={24} />
      </button>
      <button
        class="absolute top-1/2 right-3 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:right-6"
        type="button"
        aria-label={t("next_image")}
        onclick={() => (currentIndex = (currentIndex + 1) % images.length)}
      >
        <ChevronRight size={24} />
      </button>
    {/if}
  </dialog>
{/if}
