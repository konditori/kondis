<script lang="ts">
  import { page } from "$app/state";
  import { ChevronLeft, ChevronRight } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import ImageLightbox from "#lib/components/ImageLightbox.svelte";
  import VideoDurationPill from "#lib/components/VideoDurationPill.svelte";
  import type { ActivityDetail } from "#lib/types.ts";
  import { t } from "#lib/i18n.ts";
  import { isVideo, posterUrl } from "#lib/video.ts";
  let { images }: { images: ActivityDetail["images"] } = $props();
  let imageCarousel = $state<HTMLDivElement>();
  let imagePage = $state(0);
  const viewableImages = $derived(
    images.filter((image) =>
      isVideo(image) ? image.video || posterUrl(image) : posterUrl(image),
    ),
  );
  let selectedImageIndex = $state<number | null>(null);
  const imagePageCount = $derived(viewableImages.length);
  $effect(() => {
    if (imagePage >= imagePageCount) {
      imagePage = Math.max(0, imagePageCount - 1);
    }
  });
  // Photos that have been in view or next to it. They stay eager: Firefox starts a
  // running request over when its photo turns lazy, and the page number goes back
  // and forth while the gallery scrolls.
  const reachedImages = new Set<string>();
  function imageLoading(id: string, index: number) {
    if (Math.abs(index - imagePage) <= 1) reachedImages.add(id);
    return reachedImages.has(id) ? "eager" : "lazy";
  }
  // The size the feed's card has already loaded shows until the preview is there.
  function placeholder({ medium }: ActivityDetail["images"][number]) {
    return medium &&
      page.state.loadedPictures?.some((loaded) => loaded.endsWith(medium))
      ? `url("${medium}")`
      : undefined;
  }
  // Opened from the feed, the first photo gets the connection to itself until it is there,
  // or until someone moves on. The others would only make its small size show for longer.
  let firstIsDone = $state(false);
  $effect(() => {
    if (imagePage > 0) firstIsDone = true;
  });
  const waits = (index: number) =>
    index > 0 &&
    !firstIsDone &&
    page.state.loadedPictures !== undefined &&
    // A video may have no picture to wait for.
    posterUrl(viewableImages[0]!) !== null;
  function updateImagePage() {
    if (!imageCarousel) return;
    const slides = [...imageCarousel.children] as HTMLElement[];
    const nearest = slides.reduce(
      (best, slide, index) =>
        Math.abs(slide.offsetLeft - imageCarousel!.scrollLeft) <
        Math.abs(slides[best]!.offsetLeft - imageCarousel!.scrollLeft)
          ? index
          : best,
      0,
    );
    imagePage = nearest;
  }

  function scrollImages(direction: -1 | 1) {
    if (!imageCarousel) return;
    const slides = [...imageCarousel.children] as HTMLElement[];
    const next = Math.max(
      0,
      Math.min(imagePage + direction, slides.length - 1),
    );
    const slide = slides[next];
    if (!slide) return;
    imageCarousel.scrollTo({ left: slide.offsetLeft, behavior: "smooth" });
    imagePage = next;
  }
</script>

{#if viewableImages.length > 0}
  <section
    class="mt-6 grid gap-3"
    aria-label={viewableImages.some(isVideo)
      ? t("photos_and_videos")
      : t("activity_photos")}
  >
    <div
      class="flex snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      role="region"
      aria-label={t("swipeable_activity_photos")}
      bind:this={imageCarousel}
      onscroll={updateImagePage}
    >
      {#each viewableImages as image, imageIndex (image.id)}
        <div class="min-w-0 flex-[0_0_100%] snap-start">
          <figure
            class="relative m-0 flex h-[min(70vh,34rem)] min-h-72 items-center justify-center overflow-hidden rounded-lg bg-kumo-fill ring ring-kumo-line"
          >
            <button
              type="button"
              class="size-full"
              aria-label={image.caption ??
                (isVideo(image)
                  ? t("activity_video")
                  : t("open_activity_photos"))}
              onclick={() => (selectedImageIndex = imageIndex)}
            >
              {#if posterUrl(image)}
                <!-- The neighbours load early, so that the next photo is there before a swipe ends. -->
                <img
                  class="size-full bg-contain bg-center bg-no-repeat object-contain"
                  style:background-image={placeholder(image)}
                  loading={imageLoading(image.id, imageIndex)}
                  src={waits(imageIndex) ? undefined : posterUrl(image)}
                  onload={() => (firstIsDone = true)}
                  onerror={() => (firstIsDone = true)}
                  alt={image.caption ??
                    (isVideo(image)
                      ? t("activity_video")
                      : t("activity_photo"))}
                />
              {/if}
            </button>
            {#if isVideo(image) && !image.caption}
              <VideoDurationPill durationMs={image.durationMs} />
            {/if}
            {#if image.caption}<figcaption
                class="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent px-4 pt-10 pb-3 text-base text-white"
              >
                {#if isVideo(image)}<VideoDurationPill
                    durationMs={image.durationMs}
                    inline
                  />{/if}
                {image.caption}
              </figcaption>{/if}
          </figure>
        </div>
      {/each}
    </div>
    {#if imagePageCount > 1}
      <div
        class="flex items-center justify-center gap-3 text-base text-kumo-subtle tabular-nums"
        aria-label={t("photo_carousel_controls")}
      >
        <Button
          shape="square"
          class="size-8"
          icon={ChevronLeft}
          aria-label={t("previous_image")}
          onclick={() => scrollImages(-1)}
          disabled={imagePage === 0}
        />
        <span aria-live="polite">{imagePage + 1} / {imagePageCount}</span>
        <Button
          shape="square"
          class="size-8"
          icon={ChevronRight}
          aria-label={t("next_image")}
          onclick={() => scrollImages(1)}
          disabled={imagePage === imagePageCount - 1}
        />
      </div>
    {/if}
  </section>
{/if}

{#if selectedImageIndex !== null}
  <ImageLightbox
    images={viewableImages}
    initialIndex={selectedImageIndex}
    {placeholder}
    onClose={() => (selectedImageIndex = null)}
  />
{/if}
