<script lang="ts">
  import { ChevronLeft, ChevronRight, X } from "@lucide/svelte";
  import { onDestroy, untrack } from "svelte";
  import type { ActivityImage } from "#lib/types.ts";
  import { t } from "#lib/i18n.ts";
  import { isVideo } from "#lib/video.ts";

  let {
    images,
    initialIndex,
    onClose,
  }: {
    images: ActivityImage[];
    initialIndex: number;
    onClose: () => void;
  } = $props();
  let currentIndex = $state(untrack(() => initialIndex));
  $effect(() => {
    // Photos can be removed while they are open.
    if (currentIndex >= images.length)
      currentIndex = Math.max(0, images.length - 1);
  });
  const image = $derived(images[currentIndex]);
  const video = $derived(image && isVideo(image) && image.video ? image : null);
  // A video's original is the uploaded file; only its poster is a picture.
  const imageUrl = $derived(
    image && isVideo(image)
      ? (image.video ?? image.preview ?? image.thumbnail)
      : (image?.original ?? image?.preview ?? image?.thumbnail),
  );
  let player = $state<HTMLVideoElement>();

  // The original can take many seconds and megabytes. The smaller photo shows until it is here, and stays when the
  // original would not look sharper.
  const original = $derived(
    image && !isVideo(image) && image.preview ? image.original : null,
  );
  let photo = $state<HTMLImageElement>();
  let wantedOriginal = $state<string>();
  let loadedOriginal = $state<string>();
  const photoUrl = $derived(
    original && original !== loadedOriginal ? image?.preview : imageUrl,
  );
  /** Asks for the original when the screen has over a fifth more pixels each way than the smaller photo. Below that
   * only the finest texture differs, and most phones show a whole photo below it. */
  function checkSharpness() {
    if (!photo?.naturalWidth || !original) return;
    const { width, height } = photo.getBoundingClientRect();
    const pixels = devicePixelRatio * (visualViewport?.scale ?? 1);
    const shown =
      Math.min(width / photo.naturalWidth, height / photo.naturalHeight) *
      pixels;
    if (shown > 1.2) wantedOriginal = original;
  }
  $effect(() => {
    // Turning the phone, resizing the window and zooming in all end here.
    const viewport = visualViewport;
    viewport?.addEventListener("resize", checkSharpness);
    return () => viewport?.removeEventListener("resize", checkSharpness);
  });
  $effect(() => {
    if (!original || wantedOriginal !== original) return;
    const url = original;
    const loader = new Image();
    loader.src = url;
    loader.decode().then(
      () => (loadedOriginal = url),
      () => {},
    );
    // Otherwise the browser finishes a photo that was left, and the next one waits for it.
    return () => loader.removeAttribute("src");
  });

  // Once a photo shows, the smaller size of the one after it loads, or of the one before when going back.
  let direction = $state<-1 | 1>(1);
  let shownId = $state<string>();
  const upcoming = $derived.by(() => {
    if (!image || shownId !== image.id || images.length < 2) return null;
    const next =
      images[(currentIndex + direction + images.length) % images.length]!;
    return isVideo(next) ? null : next.preview;
  });
  let ahead: HTMLImageElement | undefined;
  $effect(() => {
    const { connection } = navigator as Navigator & {
      connection?: { saveData?: boolean };
    };
    // Someone may press Next before it has loaded. Stopping it then would start the download over.
    const loading = ahead?.getAttribute("src");
    if (loading !== image?.preview && loading !== upcoming)
      ahead?.removeAttribute("src");
    if (!upcoming || loading === upcoming || connection?.saveData) return;
    ahead = new Image();
    ahead.fetchPriority = "low";
    ahead.src = upcoming;
  });
  onDestroy(() => ahead?.removeAttribute("src"));

  let dialog = $state<HTMLDialogElement>();
  $effect(() => {
    if (dialog && imageUrl && !dialog.open) dialog.showModal();
  });
  onDestroy(() => {
    player?.pause();
    dialog?.close();
  });

  /** Shows another item; a playing video stops first, so nothing plays out of sight. */
  function go(step: -1 | 1) {
    player?.pause();
    direction = step;
    currentIndex = (currentIndex + step + images.length) % images.length;
  }
  function close() {
    player?.pause();
    dialog?.close();
    onClose();
  }
  function handleKeydown(event: KeyboardEvent) {
    if (!["Escape", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    // The focused player seeks with the arrows; leave them to it.
    if (event.key !== "Escape" && event.target instanceof HTMLVideoElement)
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") close();
    if (event.key === "ArrowLeft") go(-1);
    if (event.key === "ArrowRight") go(1);
  }
  const counterLabel = $derived(
    image && isVideo(image)
      ? t("video_of", { current: currentIndex + 1, total: images.length })
      : t("photo_of", { current: currentIndex + 1, total: images.length }),
  );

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
    aria-label={image?.caption ??
      (video ? t("activity_video") : t("activity_image"))}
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
      {#if video}
        {#key video.id}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video
            bind:this={player}
            class="pointer-events-auto max-h-full max-w-full rounded-md bg-black object-contain"
            src={video.video}
            poster={video.preview ?? video.thumbnail ?? undefined}
            width={video.width ?? undefined}
            height={video.height ?? undefined}
            aria-label={video.caption ?? t("activity_video")}
            controls
            playsinline
            preload="metadata"
            data-testid="lightbox-video"
          ></video>
        {/key}
      {:else}
        {#key image?.id}
          <img
            bind:this={photo}
            class="pointer-events-auto max-h-full max-w-full rounded-md object-contain"
            src={photoUrl}
            alt={image?.caption ??
              (image && isVideo(image)
                ? t("activity_video")
                : t("activity_photo"))}
            width={image?.width ?? undefined}
            height={image?.height ?? undefined}
            onload={({ currentTarget }) => {
              // A photo that was left can still arrive.
              if (currentTarget !== photo) return;
              shownId = image?.id;
              checkSharpness();
            }}
            onerror={({ currentTarget }) => {
              if (currentTarget === photo)
                wantedOriginal = original ?? undefined;
            }}
          />
        {/key}
      {/if}
      <div class="flex flex-col items-center gap-1 text-center">
        {#if images.length > 1}<span
            class="text-base text-white/70 tabular-nums"
            role="img"
            aria-label={counterLabel}>{currentIndex + 1} / {images.length}</span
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
        onclick={() => go(-1)}
      >
        <ChevronLeft size={24} />
      </button>
      <button
        class="absolute top-1/2 right-3 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:right-6"
        type="button"
        aria-label={t("next_image")}
        onclick={() => go(1)}
      >
        <ChevronRight size={24} />
      </button>
    {/if}
  </dialog>
{/if}
