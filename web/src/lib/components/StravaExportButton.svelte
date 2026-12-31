<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import { onDestroy, onMount } from "svelte";
  import { ExternalLink, RotateCw, Upload } from "@lucide/svelte";
  import { Button, LinkButton } from "kumo-svelte/components/button";
  import {
    stravaControllerGetExport,
    stravaControllerQueueExport,
    type StravaExportDtoOutput,
  } from "@kondis/sdk/effect";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { t } from "#lib/i18n.ts";
  import { serverMessage } from "#lib/strava.ts";

  let {
    activityId,
    notice = $bindable(null),
  }: {
    activityId: string;
    // What the page shows under its header: why an export failed, or what went wrong after Strava took it.
    notice?: {
      variant: "error" | "alert";
      title: string;
      description?: string;
    } | null;
  } = $props();

  let exportState = $state<StravaExportDtoOutput | null>(null);
  let sending = $state(false);
  let poll: ReturnType<typeof setTimeout> | undefined;
  let left = false;

  const status = $derived(exportState?.export?.status ?? null);
  const running = $derived(
    sending || status === "queued" || status === "uploading",
  );

  function show(next: StravaExportDtoOutput) {
    exportState = next;
    const current = next.export;
    if (current?.status === "failed") {
      notice = {
        variant: "error",
        title: t("strava_export_failed"),
        description: current.error ?? t("strava_export_failed_unknown"),
      };
    } else if (current?.status === "done" && current.error) {
      notice = { variant: "alert", title: current.error };
    } else {
      notice = null;
    }
    pollWhileRunning();
  }

  function pollWhileRunning() {
    clearTimeout(poll);
    if (!left && (status === "queued" || status === "uploading"))
      poll = setTimeout(() => void load(), 3000);
  }

  async function load() {
    try {
      show(
        await runRequest(
          stravaControllerGetExport({ id: activityId }, getSdkRequestOptions()),
        ),
      );
    } catch {
      // The button stays as it was; the next action reports any real problem.
      pollWhileRunning();
    }
  }

  async function send() {
    sending = true;
    notice = null;
    try {
      show(
        await runRequest(
          stravaControllerQueueExport(
            { id: activityId },
            getSdkRequestOptions(),
          ),
        ),
      );
    } catch (failure) {
      notice = {
        variant: "error",
        title: t("strava_could_not_send"),
        description: serverMessage(failure, "") || undefined,
      };
    } finally {
      sending = false;
    }
  }

  onMount(() => void load());
  onDestroy(() => {
    left = true;
    clearTimeout(poll);
  });
</script>

{#if exportState?.export?.status === "done" && exportState.export.url}
  <LinkButton
    variant="secondary"
    icon={ExternalLink}
    href={exportState.export.url}
    external>{t("strava_view")}</LinkButton
  >
{:else if exportState && (exportState.available || exportState.export)}
  <Button
    variant="secondary"
    icon={status === "failed" ? RotateCw : Upload}
    loading={running}
    disabled={running || !exportState.available}
    onclick={send}
    >{running
      ? t("strava_sending")
      : status === "failed"
        ? t("strava_send_again")
        : t("strava_send")}</Button
  >
{/if}
