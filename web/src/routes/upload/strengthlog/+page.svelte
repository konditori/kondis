<script lang="ts">
  import { ArrowLeft, Check, Dumbbell, LoaderCircle } from "@lucide/svelte";
  import {
    Status8 as ImportStatus,
    strengthControllerGetStrengthLogImport,
    strengthControllerImportStrengthLog,
    type StrengthLogImportStatusDtoOutput,
  } from "@kondis/sdk/effect";
  import { Button } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { onDestroy } from "svelte";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import FileDropZone from "#lib/components/FileDropZone.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";

  // Matches MAX_STRENGTHLOG_CSV_LENGTH on the server.
  const MAX_BYTES = 1_000_000;

  const Phase = {
    Idle: "idle",
    Processing: "processing",
    Done: "done",
    Error: "error",
  } as const;
  type Phase = (typeof Phase)[keyof typeof Phase];

  let input = $state<HTMLInputElement>();
  let file = $state<File>();
  let phase = $state<Phase>(Phase.Idle);
  let progress = $state<StrengthLogImportStatusDtoOutput>();
  let error = $state("");
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let pollDelay = 500;

  onDestroy(() => clearTimeout(pollTimer));

  const busy = $derived(phase === Phase.Processing);

  function selectFile(selected?: File) {
    if (!selected || busy) return;
    clearTimeout(pollTimer);
    progress = undefined;
    phase = Phase.Idle;
    const csv = selected.name.toLowerCase().endsWith(".csv");
    error = !csv
      ? t("strength_import_choose_csv")
      : selected.size > MAX_BYTES
        ? t("strength_import_invalid")
        : "";
    file = error ? undefined : selected;
  }

  async function submit() {
    if (!file || busy) return;
    phase = Phase.Processing;
    error = "";
    try {
      const csv = await file.text();
      const queued = await runRequest(
        strengthControllerImportStrengthLog(
          { strengthLogImportDto: { csv } },
          getSdkRequestOptions(),
        ),
      );
      progress = {
        importId: queued.importId,
        status: ImportStatus.Processing,
        total: queued.workouts,
        processed: 0,
        duplicates: 0,
      };
      pollDelay = 500;
      schedulePoll(queued.importId);
    } catch (cause) {
      const status = (cause as { status?: number }).status;
      phase = Phase.Error;
      error =
        status === 400 || status === 413
          ? t("strength_import_invalid")
          : t("strength_import_failed");
    }
  }

  function schedulePoll(id: string) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void poll(id), pollDelay);
  }

  async function poll(id: string) {
    try {
      progress = await runRequest(
        strengthControllerGetStrengthLogImport({ id }, getSdkRequestOptions()),
      );
    } catch {
      // A dropped request is retried on the next tick; the import keeps running on the server.
    }
    if (progress?.status === ImportStatus.Completed) {
      phase = Phase.Done;
    } else if (progress?.status === ImportStatus.Failed) {
      phase = Phase.Error;
      error = t("strength_import_stopped");
    } else {
      pollDelay = Math.min(3_000, pollDelay + 500);
      schedulePoll(id);
    }
  }

  const fileSize = (bytes: number) =>
    bytes < 1024 * 1024
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
</script>

<svelte:head><title>{t("strength_import_title")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("strength_import_title")}
    description={t("strength_import_hint")}
  >
    {#snippet lead()}
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
        href="/upload"><ArrowLeft size={16} /> {t("upload_activity")}</a
      >
    {/snippet}
  </PageHeader>

  <div class="grid gap-4">
    <FileDropZone
      icon={Dumbbell}
      title={t("strength_import_drop")}
      hint={t("strava_browse_device")}
      formats=".csv"
      disabled={busy}
      onbrowse={() => input?.click()}
      ondropfiles={(files) => selectFile(files[0])}
    />
    <input
      bind:this={input}
      class="sr-only"
      type="file"
      accept=".csv,text/csv"
      aria-label={t("strength_import_file")}
      onchange={(event) => {
        selectFile(event.currentTarget.files?.[0]);
        event.currentTarget.value = "";
      }}
    />

    {#if file}
      <LayerCard class="flex items-center justify-between gap-4 px-4 py-3">
        <span class="grid min-w-0 gap-0.5">
          <span class="truncate text-base font-medium">{file.name}</span>
          <span class="text-base text-kumo-subtle tabular-nums"
            >{fileSize(file.size)}</span
          >
        </span>
        {#if busy}<LoaderCircle
            class="animate-spin text-kumo-subtle"
            size={18}
          />{/if}
        {#if phase === Phase.Done}<span
            class="inline-flex items-center gap-1.5 text-base text-kumo-success"
            ><Check size={16} /> {t("done")}</span
          >{/if}
      </LayerCard>
    {/if}

    {#if busy}
      <p class="text-base text-kumo-subtle">
        {t("strength_import_processing")}
      </p>
    {:else if error}
      <p class="text-base text-kumo-danger" role="alert">{error}</p>
    {:else if phase === Phase.Done && progress}
      {@const imported = progress.processed - progress.duplicates}
      <p class="text-base font-medium text-kumo-success" role="status">
        {t("strength_import_done", { count: imported })}
        {#if progress.duplicates > 0}{t("strength_import_duplicates", {
            count: progress.duplicates,
          })}{/if}
        <a class="text-kumo-link underline" href="/train"
          >{t("strength_history")}</a
        >
      </p>
    {/if}

    {#if busy && progress}
      <div class="grid gap-2" aria-live="polite">
        <div
          class="h-2 overflow-hidden rounded-full bg-kumo-fill"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax={progress.total}
          aria-valuenow={progress.processed}
        >
          <span
            class="block h-full rounded-full bg-signal transition-[width] duration-300"
            style:width={`${progress.total === 0 ? 100 : (progress.processed / progress.total) * 100}%`}
          ></span>
        </div>
        <span class="text-base text-kumo-subtle tabular-nums"
          >{t("strength_import_progress", {
            processed: progress.processed,
            total: progress.total,
          })}</span
        >
      </div>
    {/if}

    <div>
      <Button
        variant="primary"
        disabled={!file || busy || phase === Phase.Done}
        onclick={() => void submit()}>{t("strength_import_workouts")}</Button
      >
    </div>
  </div>
</div>
