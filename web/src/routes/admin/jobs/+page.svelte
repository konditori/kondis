<script lang="ts">
  import * as Micro from "effect/Micro";
  import { runRequest } from "#lib/effect.ts";

  import { Name as ManualJobName } from "@kondis/sdk";
  import { Check, Images, ListChecks, RotateCw } from "@lucide/svelte";
  import { Badge } from "kumo-svelte/components/badge";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Pagination } from "kumo-svelte/components/pagination";
  import { Table } from "kumo-svelte/components/table";
  import { goto } from "$app/navigation";
  import { onMount, untrack } from "svelte";
  import {
    getSdkRequestOptions,
    jobControllerCreateJob,
    jobControllerGetAllJobStatus,
    jobControllerGetJobHistory,
    type AllJobStatusResponseDtoOutput,
    type JobHistoryResponseDtoOutput,
  } from "#lib/api.ts";
  import { relativeOrDateTime } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { subscribeToJobEvents } from "#lib/realtime.ts";

  const HISTORY_PAGE_SIZE = 75;
  const EVENT_REFRESH_INTERVAL_MS = 1_000;
  const GRAPH_BUCKET_MS = 15_000;
  const GRAPH_BUCKETS = 20;
  // A lone job should read as a small blip, not a full-height spike.
  const GRAPH_MIN_SCALE = 3;
  const GRAPH_WINDOW_MINUTES = (GRAPH_BUCKETS * GRAPH_BUCKET_MS) / 60_000;
  let { data } = $props();
  let queues = $state<AllJobStatusResponseDtoOutput>(
    untrack(() => data.queues),
  );
  let history = $state<JobHistoryResponseDtoOutput["jobs"]>(
    untrack(() => data.history.jobs),
  );
  let totalHistory = $state(untrack(() => data.history.total));
  let historyOffset = $state(untrack(() => data.historyOffset));
  let historyLoading = $state(false);
  let currentTime = $state(new Date());
  let refreshInFlight = false;
  let refreshPending = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let lastRefreshStartedAt = 0;
  let disposed = false;
  let error = $state("");
  const photoJobs = [
    {
      name: ManualJobName.ReprocessFailedPhotos,
      icon: RotateCw,
      label: t("reprocess_failed_photos"),
      queued: t("reprocess_failed_photos_queued"),
      error: t("reprocess_failed_photos_error"),
    },
    {
      name: ManualJobName.MakeMediumPhotos,
      icon: Images,
      label: t("make_medium_photos"),
      queued: t("make_medium_photos_queued"),
      error: t("make_medium_photos_error"),
    },
  ];
  type PhotoJob = (typeof photoJobs)[number];
  // The photo job started last, and how starting it went.
  let started = $state<{
    job: PhotoJob;
    status: "busy" | "queued" | "failed";
  } | null>(null);
  let currentPage = $derived(Math.floor(historyOffset / HISTORY_PAGE_SIZE) + 1);

  function updateHistoryUrl(page: number) {
    const url = new URL(window.location.href);
    url.searchParams.delete("jobsPage");
    url.searchParams.delete("jobsCount");
    if (page > 1) url.searchParams.set("jobsPage", String(page));
    void goto(url, { shallow: true, replace: true });
  }

  const queueDefinitions = [
    { key: "activityParsing", label: t("activity_processing") },
    { key: "activityEnrichment", label: t("activity_enrichment") },
    { key: "backgroundTask", label: t("imports_and_tasks") },
    { key: "imageProcessing", label: t("image_processing") },
    { key: "videoProcessing", label: t("video_processing") },
    { key: "storage", label: t("storage_tasks") },
  ] as const;

  const jobTranslationKeys = {
    ActivityUpload: "job_name_activity_upload",
    ActivityMetricCompute: "job_name_activity_metric_compute",
    ActivityBestEffortCompute: "job_name_activity_best_effort_compute",
    ActivityBestEffortRank: "job_name_activity_best_effort_rank",
    ActivityRouteMatchCompute: "job_name_activity_route_match_compute",
    ActivityParse: "job_name_activity_parse",
    ActivityManualCreate: "job_name_activity_manual_create",
    ActivityParseQueueAll: "job_name_activity_parse_queue_all",
    ActivityDelete: "job_name_activity_delete",
    ActivityImageIngest: "job_name_activity_image_ingest",
    ActivityImageAttach: "job_name_activity_image_attach",
    ActivityImageGenerateThumbnails:
      "job_name_activity_image_generate_thumbnails",
    ActivityImageGenerateQueueAll: "job_name_activity_image_generate_queue_all",
    ActivityVideoIngest: "job_name_activity_video_ingest",
    ActivityVideoCollect: "job_name_activity_video_collect",
    UserAvatarUpload: "job_name_user_avatar_upload",
    FileDelete: "job_name_file_delete",
    TemporaryFileCleanup: "job_name_temporary_file_cleanup",
  } as const;

  async function refresh() {
    if (refreshInFlight) {
      refreshPending = true;
      return;
    }
    refreshInFlight = true;
    lastRefreshStartedAt = Date.now();
    try {
      const options = getSdkRequestOptions();
      const historyLimit =
        historyOffset === 0
          ? Math.min(Math.max(history.length, HISTORY_PAGE_SIZE), 200)
          : HISTORY_PAGE_SIZE;
      const [nextQueues, nextHistory] = await runRequest(
        Micro.all(
          [
            jobControllerGetAllJobStatus(options),
            jobControllerGetJobHistory(
              { limit: historyLimit, offset: historyOffset },
              options,
            ),
          ],
          { concurrency: 2 },
        ),
      );
      queues = nextQueues;
      history = nextHistory.jobs;
      totalHistory = nextHistory.total;
      currentTime = new Date();
      error = "";
    } catch {
      // A later job event will retry. Keep the last usable dashboard state.
    } finally {
      refreshInFlight = false;
      if (refreshPending) {
        refreshPending = false;
        scheduleRefresh();
      }
    }
  }

  function scheduleRefresh() {
    if (disposed || refreshTimer) return;
    const delay = Math.max(
      0,
      EVENT_REFRESH_INTERVAL_MS - (Date.now() - lastRefreshStartedAt),
    );
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh();
    }, delay);
  }

  function jobLabel(name: string) {
    const key = jobTranslationKeys[name as keyof typeof jobTranslationKeys];
    return key ? t(key) : name;
  }

  function queueLabel(queue: string) {
    return queueDefinitions.find(({ key }) => key === queue)?.label ?? queue;
  }

  function queueGraph(queue: string, now: Date) {
    const buckets = Array.from({ length: GRAPH_BUCKETS }, () => 0);
    const windowEnd =
      Math.floor(now.getTime() / GRAPH_BUCKET_MS) * GRAPH_BUCKET_MS +
      GRAPH_BUCKET_MS;
    const windowStart = windowEnd - GRAPH_BUCKETS * GRAPH_BUCKET_MS;

    for (const job of history) {
      if (job.queue !== queue) continue;
      const timestamp = Date.parse(job.startedAt ?? job.createdAt);
      if (
        !Number.isFinite(timestamp) ||
        timestamp < windowStart ||
        timestamp >= windowEnd
      ) {
        continue;
      }
      const bucket = Math.floor((timestamp - windowStart) / GRAPH_BUCKET_MS);
      buckets[bucket] += 1;
    }

    const maximum = Math.max(...buckets, GRAPH_MIN_SCALE);
    return buckets.map((count) => ({ count, height: (count / maximum) * 100 }));
  }

  const statusBadge = {
    queued: "secondary",
    running: "warning",
    succeeded: "success",
    failed: "error",
    skipped: "outline",
  } as const;

  function statusLabel(
    status: JobHistoryResponseDtoOutput["jobs"][number]["status"],
  ) {
    switch (status) {
      case "queued":
        return t("job_status_queued");
      case "running":
        return t("job_status_running");
      case "succeeded":
        return t("job_status_succeeded");
      case "failed":
        return t("job_status_failed");
      case "skipped":
        return t("job_status_skipped");
    }
  }

  function duration(milliseconds: number | null) {
    if (milliseconds == null) return "—";
    if (milliseconds < 1000) return `${milliseconds} ms`;
    const seconds = milliseconds / 1000;
    return seconds < 60
      ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`
      : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  }

  async function loadHistoryPage(page: number) {
    if (historyLoading) return;
    historyLoading = true;
    error = "";
    const offset = (page - 1) * HISTORY_PAGE_SIZE;
    try {
      const nextHistory = await runRequest(
        jobControllerGetJobHistory(
          { limit: HISTORY_PAGE_SIZE, offset },
          getSdkRequestOptions(),
        ),
      );
      history = nextHistory.jobs;
      totalHistory = nextHistory.total;
      historyOffset = offset;
      updateHistoryUrl(page);
    } catch {
      error = t("job_dashboard_load_error");
    } finally {
      historyLoading = false;
    }
  }

  async function startPhotoJob(job: PhotoJob) {
    started = { job, status: "busy" };
    try {
      await runRequest(
        jobControllerCreateJob(
          { jobCreateDto: { name: job.name } },
          getSdkRequestOptions(),
        ),
      );
      started = { job, status: "queued" };
    } catch {
      started = { job, status: "failed" };
    }
  }

  onMount(() => {
    const unsubscribe = subscribeToJobEvents(data.eventsUrl, scheduleRefresh);
    const clock = setInterval(() => {
      currentTime = new Date();
    }, GRAPH_BUCKET_MS);

    return () => {
      disposed = true;
      unsubscribe();
      clearInterval(clock);
      clearTimeout(refreshTimer);
    };
  });
</script>

<svelte:head
  ><title>{t("job_queues")} · {t("administration")} · Kondis</title
  ></svelte:head
>

<div>
  {#if error}
    <Banner class="mb-6" variant="error" text={error} />
  {/if}

  {#if started?.status === "failed"}
    <Banner class="mb-6" variant="error" text={started.job.error} />
  {/if}

  <section
    class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-3"
    aria-label={t("job_queue_status")}
  >
    {#each queueDefinitions as definition (definition.key)}
      {@const counts = queues[definition.key].jobCounts}
      {@const graph = queueGraph(definition.key, currentTime)}
      <!-- The three subgrid rows line up the counts when a queue name wraps. -->
      <LayerCard
        as="article"
        class="relative row-span-3 grid grid-rows-subgrid gap-0 px-4 pt-3.5 pb-16 {counts.failed >
        0
          ? 'ring-(--danger-border)'
          : ''}"
      >
        <div
          class="absolute inset-x-3 bottom-0 flex h-13 items-end gap-[3px]"
          title={t("queue_activity_window", { minutes: GRAPH_WINDOW_MINUTES })}
        >
          {#each graph as bucket, index}
            <span
              class={[
                "flex-1 rounded-t-[3px]",
                bucket.count === 0
                  ? "h-[3px] bg-kumo-line"
                  : index === graph.length - 1
                    ? "bg-signal"
                    : "bg-signal/40",
              ]}
              style:height={bucket.count === 0 ? null : `${bucket.height}%`}
            ></span>
          {/each}
        </div>

        <h2
          class="relative pr-5 text-base font-medium text-balance text-kumo-default"
        >
          {definition.label}
          {#if counts.active > 0}
            <span
              class="absolute top-1.5 right-0 flex size-2"
              aria-hidden="true"
            >
              <span
                class="absolute inset-0 rounded-full bg-signal opacity-60 motion-safe:animate-ping"
              ></span>
              <span class="relative size-2 rounded-full bg-signal"></span>
            </span>
          {/if}
        </h2>
        <p class="relative mt-3 flex items-baseline gap-1.5">
          <strong
            class={[
              "text-5xl leading-none font-semibold tabular-nums",
              counts.active > 0 ? "text-signal-text" : "text-kumo-inactive",
            ]}>{counts.active}</strong
          >
          <span class="text-base text-kumo-subtle"
            >{t("queue_active_label")}</span
          >
        </p>
        <p
          class="relative mt-1.5 flex flex-wrap gap-x-3 text-base tabular-nums text-kumo-subtle"
        >
          {#if counts.queued > 0}<span
              >{t("queue_waiting_count", { count: counts.queued })}</span
            >{/if}
          {#if counts.failed > 0}<span class="font-medium text-kumo-danger"
              >{t("queue_failed_count", { count: counts.failed })}</span
            >{/if}
        </p>
      </LayerCard>
    {/each}
  </section>

  <section class="mt-12 grid gap-3" aria-labelledby="recent-jobs-heading">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <h2 id="recent-jobs-heading" class="text-lg font-semibold">
        {t("recent_jobs")}
      </h2>
      <div class="flex flex-wrap items-center gap-3">
        {#if started?.status === "queued"}<span
            class="inline-flex items-center gap-1.5 text-base font-medium text-kumo-success"
            role="status"
            ><Check size={16} />
            {started.job.queued}</span
          >{/if}
        {#each photoJobs as job (job.name)}
          {@const busy = started?.status === "busy"}
          <Button
            variant="secondary"
            icon={job.icon}
            loading={busy && started?.job.name === job.name}
            disabled={busy}
            onclick={() => startPhotoJob(job)}>{job.label}</Button
          >
        {/each}
      </div>
    </div>

    {#if history.length === 0}
      <LayerCard>
        <Empty
          title={t("no_job_history")}
          description={t("no_job_history_description")}
        >
          {#snippet icon()}<ListChecks size={28} strokeWidth={1.5} />{/snippet}
        </Empty>
      </LayerCard>
    {:else}
      <LayerCard class="overflow-x-auto">
        <Table class={historyLoading ? "opacity-60" : undefined}>
          <Table.Header variant="compact">
            <Table.Row>
              <Table.Head>{t("job")}</Table.Head>
              <Table.Head class="max-md:hidden">{t("queue")}</Table.Head>
              <Table.Head>{t("status")}</Table.Head>
              <Table.Head class="max-sm:hidden">{t("started")}</Table.Head>
              <Table.Head class="text-right">{t("duration")}</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each history as job (job.id)}
              <Table.Row>
                <Table.Cell class="align-top">
                  <div class="grid gap-0.5">
                    {#if job.activityId}
                      <a
                        class="font-medium text-kumo-default hover:text-kumo-link hover:underline"
                        href={`/activities/${job.activityId}`}
                        >{jobLabel(job.name)}</a
                      >
                    {:else}
                      <span class="font-medium">{jobLabel(job.name)}</span>
                    {/if}
                    <span class="text-base text-kumo-subtle md:hidden"
                      >{queueLabel(job.queue)}</span
                    >
                    {#if job.attempt > 1}<span
                        class="text-base text-kumo-subtle"
                        >{t("attempt_number", { number: job.attempt })}</span
                      >{/if}
                    {#if job.error}
                      <details class="group mt-1 text-base">
                        <summary
                          class="w-max font-medium text-kumo-danger hover:underline"
                          >{t("view_error")}</summary
                        >
                        <p
                          class="mt-1.5 max-w-prose rounded-md bg-kumo-danger-tint px-3 py-2 break-words text-kumo-danger"
                        >
                          {job.error}
                        </p>
                      </details>
                    {/if}
                  </div>
                </Table.Cell>
                <Table.Cell class="align-top text-kumo-subtle max-md:hidden"
                  >{queueLabel(job.queue)}</Table.Cell
                >
                <Table.Cell class="align-top">
                  <Badge variant={statusBadge[job.status]}
                    >{statusLabel(job.status)}</Badge
                  >
                </Table.Cell>
                <Table.Cell class="align-top text-kumo-subtle max-sm:hidden">
                  <time datetime={job.startedAt ?? job.createdAt}
                    >{relativeOrDateTime(
                      job.startedAt ?? job.createdAt,
                      currentTime,
                    )}</time
                  >
                </Table.Cell>
                <Table.Cell class="text-right align-top tabular-nums"
                  >{duration(job.durationMs)}</Table.Cell
                >
              </Table.Row>
            {/each}
          </Table.Body>
        </Table>
      </LayerCard>

      <Pagination
        page={currentPage}
        perPage={HISTORY_PAGE_SIZE}
        totalCount={totalHistory}
        setPage={(page) => void loadHistoryPage(page)}
        labels={{
          navigation: t("pagination"),
          firstPage: t("first_page"),
          previousPage: t("previous_page"),
          nextPage: t("next_page"),
          lastPage: t("last_page"),
          pageNumber: t("go_to_page"),
        }}
        text={({ pageShowingRange }) =>
          t("jobs_shown", { shown: pageShowingRange, total: totalHistory })}
      />
    {/if}
  </section>
</div>
