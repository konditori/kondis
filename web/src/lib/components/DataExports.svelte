<script lang="ts">
  import {
    DataExportScope,
    DataExportStatus,
    type DataExportListResponseDto,
    type DataExportResponseDto,
  } from "@kondis/sdk";
  import { Download, FileArchive, Trash2 } from "@lucide/svelte";
  import { Badge } from "kumo-svelte/components/badge";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Radio } from "kumo-svelte/components/radio";
  import { onMount } from "svelte";
  import { fetchResponse, runRequest } from "#lib/effect.ts";
  import { localDate, relativeOrDateTime } from "#lib/format.ts";
  import { preferredLocale, t } from "#lib/i18n.ts";
  import { formatBytes } from "#lib/takeout/progress.ts";

  let { scope }: { scope: DataExportScope } = $props();

  const GIBIBYTE = 1024 ** 3;
  // Binary gigabytes, named the way Google Takeout names its choices.
  const PART_SIZES = [1, 2, 4];
  // How often an export being written is checked on.
  const POLL_MS = 3_000;

  const statusBadge = {
    [DataExportStatus.Queued]: "secondary",
    [DataExportStatus.Running]: "warning",
    [DataExportStatus.Ready]: "success",
    [DataExportStatus.Failed]: "error",
  } as const;
  const statusLabel = {
    [DataExportStatus.Queued]: "export_status_queued",
    [DataExportStatus.Running]: "export_status_running",
    [DataExportStatus.Ready]: "export_status_ready",
    [DataExportStatus.Failed]: "export_status_failed",
  } as const;

  let exports = $state<DataExportResponseDto[]>([]);
  let loaded = $state(false);
  let partSize = $state(String(2 * GIBIBYTE));
  let busy = $state(false);
  let error = $state("");
  const locale = preferredLocale();

  const unfinished = $derived(
    exports.some(
      (item) =>
        item.status === DataExportStatus.Queued ||
        item.status === DataExportStatus.Running,
    ),
  );

  async function refresh() {
    const response = await runRequest(fetchResponse(fetch, "/api/v1/exports"));
    if (!response.ok) return;
    const body = (await response.json()) as Partial<DataExportListResponseDto>;
    exports = (body.exports ?? []).filter((item) => item.scope === scope);
    loaded = true;
  }

  onMount(() => {
    void refresh();
    const timer = setInterval(() => {
      if (unfinished) void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  });

  async function start() {
    busy = true;
    error = "";
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/exports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope, partSize: Number(partSize) }),
        }),
      );
      if (!response.ok) throw new Error();
      const created = (await response.json()) as DataExportResponseDto;
      // The timer keeps it up to date from here.
      exports = [created, ...exports.filter(({ id }) => id !== created.id)];
    } catch {
      error = t("export_could_not_start");
    } finally {
      busy = false;
    }
  }

  async function remove(id: string) {
    error = "";
    try {
      const response = await runRequest(
        fetchResponse(fetch, `/api/v1/exports/${id}`, { method: "DELETE" }),
      );
      if (!response.ok) throw new Error();
      exports = exports.filter((item) => item.id !== id);
    } catch {
      error = t("export_could_not_delete");
    }
  }

  function progress(item: DataExportResponseDto): string {
    const counts =
      scope === DataExportScope.User
        ? t("export_progress_user", {
            activities: item.progress.activities ?? 0,
            photos: item.progress.photos ?? 0,
          })
        : t("export_progress_server", {
            rows: item.progress.rows ?? 0,
            files: item.progress.files ?? 0,
          });
    const written = t("export_written", {
      size: formatBytes(item.progress.bytes ?? 0, locale),
      parts: item.partsWritten,
    });
    return `${counts} · ${written}`;
  }
</script>

<div class="grid gap-4">
  <LayerCard class="grid gap-5 px-5 py-4">
    <Radio
      name={`partSize-${scope}`}
      legend={t("export_part_size")}
      appearance="card"
      orientation="horizontal"
      bind:value={partSize}
      options={PART_SIZES.map((size) => ({
        value: String(size * GIBIBYTE),
        label: `${size} GB`,
      }))}
    />
    <div class="flex flex-wrap items-center gap-3">
      <Button
        variant="primary"
        icon={FileArchive}
        loading={busy}
        disabled={busy || unfinished}
        onclick={start}>{t("export_start")}</Button
      >
    </div>
    {#if error}<Banner variant="error" text={error} />{/if}
  </LayerCard>

  {#if loaded && exports.length === 0}
    <p class="text-base text-kumo-subtle">{t("export_none")}</p>
  {/if}

  {#each exports as item (item.id)}
    <LayerCard class="grid gap-3 px-5 py-4">
      <div class="flex flex-wrap items-center gap-3">
        <Badge variant={statusBadge[item.status]}
          >{t(statusLabel[item.status])}</Badge
        >
        <span class="text-base text-kumo-default"
          >{relativeOrDateTime(item.createdAt)}</span
        >
        <span class="text-base text-kumo-subtle">{progress(item)}</span>
        <Button
          class="ml-auto"
          variant="ghost"
          icon={Trash2}
          aria-label={t("export_delete")}
          onclick={() => remove(item.id)}>{t("remove")}</Button
        >
      </div>
      {#if item.status === DataExportStatus.Failed && item.error}
        <Banner variant="error" text={item.error} />
      {/if}
      {#if item.status === DataExportStatus.Ready}
        <ul class="grid gap-2">
          {#each item.parts as part (part.index)}
            <li class="grid gap-0.5">
              <a
                class="inline-flex items-center gap-2 text-base font-medium text-kumo-link hover:underline"
                href={`/api/v1/exports/${item.id}/parts/${part.index}`}
                download={part.name}
                aria-label={t("export_download_part", { name: part.name })}
              >
                <Download size={16} />
                {part.name}
                <span class="font-normal text-kumo-subtle"
                  >{formatBytes(part.size, locale)}</span
                >
              </a>
              <code class="text-sm break-all text-kumo-subtle"
                >{t("export_checksum")} {part.sha256}</code
              >
            </li>
          {/each}
        </ul>
        {#if item.progress.missing}
          <p class="text-base text-kumo-subtle">
            {t("export_missing_files", { count: item.progress.missing })}
          </p>
        {/if}
        <p class="text-base text-kumo-subtle">
          {t("export_available_until", { date: localDate(item.expiresAt) })}
        </p>
      {/if}
    </LayerCard>
  {/each}
</div>
