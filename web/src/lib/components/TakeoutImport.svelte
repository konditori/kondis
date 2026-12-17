<script lang="ts">
  import { onMount } from "svelte";
  import { refreshAll } from "$app/navigation";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Archive, ArrowLeft, Check, FolderInput } from "@lucide/svelte";
  import FileDropZone from "#lib/components/FileDropZone.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { preferredLocale, t } from "#lib/i18n.ts";
  import {
    TAKEOUT_STEPS,
    formatBytes,
    formatClock,
    isFinished,
    overallPercent,
    stepProgress,
    stepStates,
  } from "#lib/takeout/progress.ts";
  import {
    takeoutUploads,
    type TakeoutSource,
  } from "#lib/takeout/takeout-upload.svelte.ts";

  let { source }: { source: TakeoutSource } = $props();

  // The words that differ between a Strava export and a Kondis takeout.
  const COPY = {
    strava: {
      title: "import_strava_title",
      description: "import_strava_description",
      howTo: "takeout_how_to",
      drop: "strava_drop_takeout",
      icon: Archive,
    },
    kondis: {
      title: "import_kondis_title",
      description: "import_kondis_description",
      howTo: "kondis_takeout_how_to",
      drop: "kondis_drop_takeout",
      icon: FolderInput,
    },
  } as const;

  const upload = $derived(takeoutUploads[source]);
  const copy = $derived(COPY[source]);

  let input = $state<HTMLInputElement>();
  let now = $state(Date.now());
  let refreshedFor = "";

  onMount(() => {
    const stopWatching = upload.watch();
    const clock = setInterval(() => (now = Date.now()), 1_000);
    return () => {
      stopWatching();
      clearInterval(clock);
    };
  });

  // Closing the tab mid-upload loses the rest of the file; the browser asks first.
  $effect(() => {
    if (!upload.uploading) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  });

  const item = $derived(upload.current);
  const locale = $derived(preferredLocale());
  const bytes = (value: number) => formatBytes(value, locale);
  const status = $derived(item?.status);
  const receiving = $derived(status === "receiving");
  const finished = $derived(status ? isFinished(status) : false);
  const states = $derived(item && stepStates(item));
  const progress = $derived(item && stepProgress(item, upload.sent));
  const percent = $derived(item ? overallPercent(item, upload.sent) : 0);
  const size = $derived(item?.archive?.size ?? 0);
  const sent = $derived(Math.max(upload.sent, item?.archive?.received ?? 0));
  const elapsed = $derived(
    item
      ? ((finished ? Date.parse(item.updatedAt) : now) -
          Date.parse(item.createdAt)) /
          1000
      : 0,
  );
  const timeLeft = $derived(
    upload.rate && upload.rate > 0 ? (size - sent) / upload.rate : null,
  );
  const imported = $derived(
    item ? Math.max(0, item.processed - item.duplicates - item.failed) : 0,
  );
  const stepIndex = $derived(
    TAKEOUT_STEPS.findIndex((step) => states?.[step.key] === "active"),
  );

  const title = $derived.by(() => {
    if (!item) return "";
    if (status === "completed") return t("takeout_done_title");
    if (status === "failed") return t("takeout_failed_title");
    if (status === "cancelled") return t("takeout_cancelled_title");
    if (receiving)
      return t("takeout_uploading_title", { name: item.archive?.name ?? "" });
    return t("takeout_processing_title");
  });

  // Show the new activities everywhere once the import is done.
  $effect(() => {
    if (status === "completed" && item && refreshedFor !== item.importId) {
      refreshedFor = item.importId;
      void refreshAll();
    }
  });

  function pick(files?: FileList | File[] | null) {
    const file = files?.[0];
    if (file) void upload.choose(file);
    if (input) input.value = "";
  }
</script>

<PageHeader title={t(copy.title)} description={t(copy.description)}>
  {#snippet lead()}
    <a
      class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
      href="/settings"><ArrowLeft size={16} /> {t("settings")}</a
    >
  {/snippet}
</PageHeader>

<input
  bind:this={input}
  class="sr-only"
  type="file"
  accept=".zip,application/zip"
  aria-label={t(copy.title)}
  onchange={(event) => pick(event.currentTarget.files)}
/>

<div class="grid gap-5">
  {#if upload.error}
    <Banner variant="error" text={upload.error} />
  {/if}

  {#if !item || upload.stalled}
    {#if upload.stalled && item?.archive}
      <p class="max-w-prose text-base text-kumo-default" role="status">
        {t("takeout_resume_hint", {
          name: item.archive.name,
          percent: Math.floor(
            (item.archive.received / item.archive.size) * 100,
          ),
        })}
      </p>
    {:else if upload.loaded}
      <p class="max-w-prose text-base text-kumo-subtle">
        {t(copy.howTo)}
      </p>
    {/if}
    <FileDropZone
      icon={copy.icon}
      title={upload.stalled ? t("takeout_resume_upload") : t(copy.drop)}
      hint={t("strava_browse_device")}
      formats={upload.limit
        ? t("takeout_size_limit", { size: bytes(upload.limit) })
        : ".zip"}
      disabled={!upload.loaded}
      onbrowse={() => input?.click()}
      ondropfiles={(files) => pick(files)}
    />
    {#if upload.stalled}
      <div>
        <Button variant="secondary" onclick={() => void upload.stop()}
          >{t("takeout_stop_import")}</Button
        >
      </div>
    {/if}
  {:else if states && progress}
    <LayerCard class="grid gap-6 p-5 sm:p-7">
      <div class="flex items-start justify-between gap-6">
        <div class="grid min-w-0 gap-1.5">
          <h2
            class="text-xl font-semibold break-words text-kumo-default sm:text-2xl"
          >
            {title}
          </h2>
          <p
            class={[
              "text-base",
              status === "failed" ? "text-kumo-danger" : "text-kumo-subtle",
            ]}
            role="status"
            aria-live="polite"
          >
            {#if upload.retrying}
              {t("takeout_retrying")}
            {:else if receiving}
              {t("takeout_keep_page_open")}
            {:else if status === "failed"}
              {item.error ?? t("strava_import_failed")}
            {:else if !finished && stepIndex >= 0}
              {t(TAKEOUT_STEPS[stepIndex].label)}…
            {:else if status === "completed" && item.error}
              {item.error}
            {/if}
          </p>
        </div>
        {#if status !== "failed" && status !== "cancelled"}
          <p
            class="percent shrink-0 leading-none font-bold text-kumo-default tabular-nums"
            aria-hidden="true"
          >
            {percent}<span
              class="ml-0.5 text-2xl font-semibold text-kumo-subtle">%</span
            >
          </p>
        {/if}
      </div>

      <!-- One segment per step, as wide as that step's share of the work. -->
      <div
        class="flex h-2.5 gap-1"
        role="progressbar"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={percent}
        aria-label={title}
      >
        {#each TAKEOUT_STEPS as step (step.key)}
          {@const checking =
            states[step.key] === "active" && step.key === "check"}
          <span
            class="relative h-full overflow-hidden rounded-full bg-kumo-fill"
            style:flex-grow={step.share}
          >
            <span
              class={[
                "absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ease-out",
                status === "failed" || status === "cancelled"
                  ? "bg-kumo-interact"
                  : "bg-signal",
                checking && "motion-safe:animate-pulse",
              ]}
              style:width={`${(checking ? 1 : progress[step.key]) * 100}%`}
            ></span>
          </span>
        {/each}
      </div>

      <dl
        class={[
          "grid gap-x-6 gap-y-4 sm:flex sm:flex-wrap sm:gap-x-10",
          receiving ? "grid-cols-2" : "grid-cols-3",
        ]}
      >
        {#snippet stat(label: string, value: string, detail = "")}
          <div class="grid gap-1">
            <dt class="text-base text-kumo-subtle">{label}</dt>
            <dd
              class="text-xl font-semibold text-kumo-default tabular-nums sm:text-2xl"
            >
              {value}{#if detail}<span
                  class="ml-1.5 text-base font-medium text-kumo-subtle"
                  >{detail}</span
                >{/if}
            </dd>
          </div>
        {/snippet}
        {#if status === "completed"}
          {@render stat(t("takeout_imported"), String(imported))}
          {@render stat(t("takeout_duplicates"), String(item.duplicates))}
          {@render stat(t("takeout_failed"), String(item.failed))}
        {:else if receiving}
          {@render stat(t("takeout_elapsed"), formatClock(elapsed))}
          {@render stat(
            t("takeout_sent"),
            bytes(sent),
            t("takeout_of_total", { total: bytes(size) }),
          )}
          {@render stat(
            t("takeout_speed"),
            upload.rate === null ? "–" : `${bytes(upload.rate)}/s`,
          )}
          {@render stat(
            t("takeout_time_left"),
            timeLeft === null ? "–" : formatClock(timeLeft),
          )}
        {:else if !finished}
          {@render stat(t("takeout_elapsed"), formatClock(elapsed))}
          {@render stat(
            t("takeout_step"),
            String(stepIndex + 1),
            t("takeout_of_total", { total: TAKEOUT_STEPS.length }),
          )}
          {#if item.total !== null}
            {@render stat(
              t("takeout_activities"),
              String(item.processed),
              t("takeout_of_total", { total: item.total }),
            )}
          {/if}
        {/if}
      </dl>

      {#if !finished}
        <ol class="grid gap-3.5 border-t border-kumo-hairline pt-5">
          {#each TAKEOUT_STEPS as step (step.key)}
            {@const state = states[step.key]}
            {@const stepPercent = Math.floor(progress[step.key] * 100)}
            <li class="flex items-center gap-3.5">
              <span
                class={[
                  "grid size-6 shrink-0 place-items-center rounded-full",
                  state === "done" && "bg-signal text-on-signal",
                  state === "active" && "ring-2 ring-signal ring-inset",
                  state === "pending" && "ring-2 ring-kumo-line ring-inset",
                ]}
                aria-hidden="true"
              >
                {#if state === "done"}
                  <Check size={14} strokeWidth={3} />
                {:else if state === "active"}
                  <span class="size-2 rounded-full bg-signal"></span>
                {/if}
              </span>
              <span
                class={[
                  "flex-1 text-base sm:text-lg",
                  state === "active"
                    ? "font-semibold text-kumo-default"
                    : state === "done"
                      ? "text-kumo-default"
                      : "text-kumo-subtle",
                ]}
              >
                {t(step.label)}
                {#if state === "done"}<span class="sr-only">, {t("done")}</span
                  >{/if}
              </span>
              {#if state === "active" && step.key !== "check"}
                <span
                  class="text-base font-semibold text-kumo-default tabular-nums"
                  >{stepPercent}%</span
                >
              {/if}
            </li>
          {/each}
        </ol>
      {/if}

      {#if item.failures.length > 0}
        <div class="grid gap-3 border-t border-kumo-hairline pt-5">
          <h3 class="text-base font-semibold text-kumo-default">
            {t("strava_failed_items")}
          </h3>
          <ul class="grid gap-2.5">
            {#each item.failures as failure (failure.itemKey)}
              <li class="grid min-w-0 gap-0.5">
                <span class="truncate text-base text-kumo-default"
                  >{failure.name ??
                    failure.itemKey.replace(/^[a-z]+:/, "")}</span
                >
                <span class="text-base break-words text-kumo-subtle"
                  >{failure.error ?? t("strava_import_failed")}</span
                >
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      <div class="grid justify-items-start gap-3">
        {#if finished}
          <Button variant="primary" onclick={() => upload.dismiss()}
            >{t("takeout_import_another")}</Button
          >
        {:else}
          <Button variant="secondary" onclick={() => void upload.stop()}
            >{receiving
              ? t("takeout_stop_upload")
              : t("takeout_stop_import")}</Button
          >
          {#if !receiving}
            <p class="text-base text-kumo-subtle">{t("takeout_leave_page")}</p>
          {/if}
        {/if}
      </div>
    </LayerCard>
  {/if}
</div>

<style>
  .percent {
    font-size: clamp(3.25rem, 9vw, 4.75rem);
    letter-spacing: -0.04em;
  }
</style>
