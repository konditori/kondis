<script lang="ts">
  import { ArrowLeft, Check, Dumbbell, LoaderCircle } from "@lucide/svelte";
  import { strengthControllerImportStrengthLog } from "@kondis/sdk/effect";
  import { Button } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import FileDropZone from "#lib/components/FileDropZone.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";

  // Matches MAX_STRENGTHLOG_CSV_LENGTH on the server.
  const MAX_BYTES = 1_000_000;

  let input = $state<HTMLInputElement>();
  let file = $state<File>();
  let busy = $state(false);
  let count = $state<number>();
  let error = $state("");

  function selectFile(selected?: File) {
    if (!selected || busy) return;
    count = undefined;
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
    busy = true;
    error = "";
    try {
      const csv = await file.text();
      const result = await runRequest(
        strengthControllerImportStrengthLog(
          { strengthLogImportDto: { csv } },
          getSdkRequestOptions(),
        ),
      );
      count = result.workouts;
    } catch (cause) {
      const status = (cause as { status?: number }).status;
      error =
        status === 400 || status === 413
          ? t("strength_import_invalid")
          : t("strength_import_failed");
    } finally {
      busy = false;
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
        {#if count !== undefined}<span
            class="inline-flex items-center gap-1.5 text-base text-kumo-success"
            ><Check size={16} /> {t("done")}</span
          >{/if}
      </LayerCard>
    {/if}

    {#if error}
      <p class="text-base text-kumo-danger" role="alert">{error}</p>
    {:else if count !== undefined}
      <p class="text-base font-medium text-kumo-success" role="status">
        {t("strength_import_queued", { count })}
        <a class="text-kumo-link underline" href="/train"
          >{t("strength_history")}</a
        >
      </p>
    {/if}

    <div>
      <Button
        variant="primary"
        disabled={!file || busy || count !== undefined}
        onclick={() => void submit()}>{t("strength_import_workouts")}</Button
      >
    </div>
  </div>
</div>
