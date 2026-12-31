<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import {
    ArrowLeft,
    Check,
    ChevronRight,
    Heart,
    ImagePlus,
    MapPinned,
    Medal,
    Pencil,
    Trash2,
    X,
  } from "@lucide/svelte";
  import { goto, invalidateAll } from "$app/navigation";
  import { page } from "$app/state";
  import { untrack } from "svelte";
  import {
    activityControllerDeleteById,
    activityControllerGetById,
    activityControllerUpdateById,
    ActivityUpdateSport,
    getSdkRequestOptions,
    socialControllerLikers,
  } from "#lib/api.ts";
  import {
    activityImageControllerDelete,
    activityImageControllerList,
    activityImageControllerUpdate,
    activityImageControllerUpload,
    strengthControllerEditFinished,
    strengthControllerGet,
    Type8,
    Type9,
  } from "@kondis/sdk/effect";
  import {
    ActivityMapType,
    activityMapType,
    activityTypeLabel,
    activityTypeOptions,
    activityTypeSettings,
    sportIcon,
  } from "#lib/activity-types.ts";
  import {
    bestEffortLabel,
    bestEffortRecordName,
    powerDurationLabel,
  } from "#lib/best-efforts.ts";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button, LinkButton } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Input } from "kumo-svelte/components/input";
  import { InputArea } from "kumo-svelte/components/input-area";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Popover } from "kumo-svelte/components/popover";
  import { Select } from "kumo-svelte/components/select";
  import ActivityProfile from "#lib/components/ActivityProfile.svelte";
  import ActivityComments from "#lib/components/ActivityComments.svelte";
  import ActivityImageGallery from "#lib/components/ActivityImageGallery.svelte";
  import ActivityPhotoEditor from "#lib/components/ActivityPhotoEditor.svelte";
  import PendingVideoTiles from "#lib/components/PendingVideoTiles.svelte";
  import {
    loadVideoCapability,
    videoUploads,
  } from "#lib/video-upload.svelte.ts";
  import { mediaAccept, splitMedia, videoCapability } from "#lib/video.ts";
  import { photoChanges, sendPhotoChanges } from "#lib/photo-edits.ts";
  import {
    pickedPhotos,
    sendPhotos,
    type FailedPhotos,
    type PickedPhoto,
  } from "#lib/photo-upload.ts";
  import ActivityMetrics from "#lib/components/ActivityMetrics.svelte";
  import LoggedSets from "#lib/components/strength/LoggedSets.svelte";
  import SetsEditor from "#lib/components/strength/SetsEditor.svelte";
  import StravaExportButton from "#lib/components/StravaExportButton.svelte";
  import WorkoutLifts from "#lib/components/strength/WorkoutLifts.svelte";
  import { appWeightUnit, formatWeightIn, uuid } from "#lib/strength.ts";
  import type {
    Block,
    Op,
    WorkoutDoc,
    WorkoutSet,
  } from "#lib/workout-store.svelte.ts";
  import RouteMap from "#lib/components/RouteMap.svelte";
  import LocationMap from "#lib/components/LocationMap.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import { userDisplayName } from "#lib/user-name.ts";
  import { canEditActivity } from "#lib/activity-access.ts";
  import {
    activityEventsOpen,
    subscribeToActivityEvents,
  } from "#lib/realtime.ts";
  import {
    activityName,
    distance,
    duration,
    effortDuration,
    elevation,
    localDate,
    localTime,
    pace,
    ordinal,
    speed,
  } from "#lib/format.ts";
  import type { Activity, ActivityDetail, ActivityImage } from "#lib/types.ts";
  import { heatGradientCss } from "#lib/heatmap.ts";
  import { t } from "#lib/i18n.ts";

  // Whole-ride records: each is a single number, not a timed distance effort.
  const RIDE_RECORD_TYPES = ["longest_ride", "biggest_climb", "elevation_gain"];

  let { data } = $props();
  let updatedActivity = $state<Partial<Activity> | null>(null);
  let updatedBestEfforts = $state<ActivityDetail["bestEfforts"] | undefined>(
    undefined,
  );
  // How many activities share the route, when the server was still looking for them as the page loaded.
  let foundMatches = $state<{ id: string; count: number } | null>(null);
  const activity = $derived<ActivityDetail>({
    ...data.activity,
    ...(updatedActivity ?? {}),
    ...(updatedBestEfforts === undefined
      ? {}
      : { bestEfforts: updatedBestEfforts }),
    matchedRouteCount:
      data.activity.matchedRouteCount ??
      (foundMatches && foundMatches.id === data.activity.id
        ? foundMatches.count
        : null),
  });
  let editing = $state(false);
  let saving = $state(false);
  let deleting = $state(false);
  let editError = $state("");
  let draftName = $state("");
  let draftDescription = $state("");
  let draftExcludeFromRankings = $state(false);
  // Null follows the sport's default, so changing the sport in the form changes the map too.
  let draftMapType = $state<ActivityMapType | null>(null);
  // The photos as the editor opened on them, and as the athlete has removed and reordered them since.
  let photosAtEdit = $state<ActivityImage[]>([]);
  let draftPhotos = $state<ActivityImage[]>([]);
  let draftTags = $state<Activity["tags"]>([]);
  // A strength activity's workout, fetched when the form opens, and its sets as the form changes them.
  let workoutDoc = $state<WorkoutDoc | null>(null);
  let workoutLoad = $state<"idle" | "loading" | "failed">("idle");
  let draftBlocks = $state<Block[]>([]);
  let likers = $state<
    | {
        id: string;
        firstName: string;
        lastName: string;
        avatarUrl: string | null;
      }[]
    | null
  >(null);
  let likersOpen = $state(false);
  let likersLoading = $state(false);
  let likersFailed = $state(false);
  let photoInput = $state<HTMLInputElement>();
  let uploadingPhotos = $state(false);
  // Photos the server has taken but not yet made ready to show.
  let processingPhotoIds = $state<string[]>([]);
  let photoError = $state("");
  // The photos of the last upload that are not on the activity.
  let failedPhotos = $state.raw<FailedPhotos | null>(null);
  let stravaNotice = $state<{
    variant: "error" | "alert";
    title: string;
    description?: string;
  } | null>(null);
  let photoPoll: ReturnType<typeof setTimeout> | undefined;
  let left = false;
  const canEditCurrentActivity = $derived(
    canEditActivity(activity.userId, data.user?.id),
  );
  // Whether this server takes videos, asked only of owners who can add them.
  let videoSupport = $state(videoCapability(null));
  let videoError = $state("");
  $effect(() => {
    if (!canEditCurrentActivity) return;
    let current = true;
    void loadVideoCapability().then((capability) => {
      if (current) videoSupport = capability;
    });
    return () => {
      current = false;
    };
  });
  // The videos the server is still converting, or could not convert, also show after the page is reloaded.
  $effect(() => {
    if (videoSupport.enabled && canEditCurrentActivity)
      void videoUploads.resume(data.activity.id);
  });
  // The owner's videos still uploading or converting; once the activity shows one, its tile goes.
  const ownVideos = $derived(videoUploads.forActivity(activity.id));
  const refreshingVideos = new Set<string>();
  const pendingVideos = $derived(
    ownVideos.filter(
      (video) =>
        video.phase !== "ready" &&
        !(video.id && activity.images?.some((image) => image.id === video.id)),
    ),
  );
  $effect(() => {
    const shown = ownVideos.filter(
      (video) =>
        video.id && activity.images?.some((image) => image.id === video.id),
    );
    for (const video of shown) videoUploads.remove(video.key);
    const ready = ownVideos.filter(
      (video) =>
        video.phase === "ready" &&
        !shown.includes(video) &&
        !refreshingVideos.has(video.key),
    );
    if (ready.length === 0) return;
    for (const video of ready) refreshingVideos.add(video.key);
    // The realtime event may be late or lost; fetch the activity's media now.
    void refreshImages().then(() => {
      for (const video of ready) {
        refreshingVideos.delete(video.key);
        videoUploads.remove(video.key);
      }
    });
  });
  const tagLabels: Record<Activity["tags"][number], string> = {
    race: t("race"),
    long_run: t("long_run"),
    commute: t("commute"),
    workout: t("workout"),
    competition: t("competition"),
    recovery: t("recovery"),
    with_pet: t("with_pet"),
    with_kid: t("with_kid"),
    for_a_cause: t("for_a_cause"),
  };
  const availableTags = $derived(
    (Object.keys(tagLabels) as Activity["tags"][number][]).filter(
      (tag) =>
        tag !== "long_run" ||
        ["run", "trail_run", "virtual_run"].includes(draftSport),
    ),
  );
  const activityTypeOptionsList = $derived(
    activityTypeOptions(data.activityTypes),
  );
  let draftSport = $state<Activity["sport"]>("other" as Activity["sport"]);
  const Icon = $derived(sportIcon(activity.sport));
  const excludedFromRankings = $derived(activity.excludeFromRankings);
  const activitySettings = $derived(
    activityTypeSettings(data.activityTypes, activity.sport),
  );
  const mapStyle = $derived(activityMapType(data.activityTypes, activity));
  const draftSportMapType = $derived(
    activityTypeSettings(data.activityTypes, draftSport).mapType,
  );
  const draftEffectiveMapType = $derived(draftMapType ?? draftSportMapType);
  const mapTypeOptions = [
    { value: ActivityMapType.Route, label: t("map_type_route") },
    { value: ActivityMapType.Heatmap, label: t("map_type_heatmap") },
  ];
  const isCyclingEffort = $derived(
    [
      "ride",
      "gravel_ride",
      "mountain_bike_ride",
      "virtual_ride",
      "e_bike_ride",
      "e_mountain_bike_ride",
    ].includes(activity.sport),
  );
  const hasBestEffortAchievements = $derived(
    !excludedFromRankings &&
      (activity.bestEfforts?.some(
        (effort) => bestEffortAchievement(effort) !== null,
      ) ??
        false),
  );
  const hasGpsRoute = $derived((activity.track?.coordinates.length ?? 0) > 0);
  const awaitsMatches = $derived(
    hasGpsRoute && activity.matchedRouteCount === null,
  );
  const recordBestEfforts = $derived(
    activity.bestEfforts?.filter((effort) =>
      RIDE_RECORD_TYPES.includes(effort.type),
    ) ?? [],
  );
  const distanceBestEfforts = $derived(
    activity.bestEfforts?.filter(
      (effort) =>
        !effort.type.startsWith("power_") &&
        !RIDE_RECORD_TYPES.includes(effort.type),
    ) ?? [],
  );
  const hasBestEffortHeartRate = $derived(
    distanceBestEfforts.some((effort) => effort.avgHr != null),
  );
  const powerBestEfforts = $derived(
    activity.bestEfforts?.filter((effort) =>
      effort.type.startsWith("power_"),
    ) ?? [],
  );
  const mapMedals = $derived(
    excludedFromRankings
      ? []
      : (activity.bestEfforts ?? [])
          .filter(
            (effort) => effort.overallRank >= 1 && effort.overallRank <= 3,
          )
          .flatMap((effort) => {
            const achievement = bestEffortAchievement(effort);
            return achievement && achievement.rank === effort.overallRank
              ? [
                  {
                    type: effort.type,
                    rank: effort.overallRank,
                    endTime: effort.endTime,
                    distance: effort.distance,
                    isPower: effort.type.startsWith("power_"),
                    label:
                      effort.type === "biggest_climb" ||
                      effort.type === "elevation_gain" ||
                      effort.type === "longest_ride"
                        ? bestEffortLabel(effort.type)
                        : effort.type.startsWith("power_")
                          ? t("best_power_effort", {
                              effort: bestEffortLabel(effort.type),
                            })
                          : effort.overallRank === 1
                            ? `${t("fastest")} ${bestEffortLabel(effort.type)}`
                            : t("ranked_fastest_effort", {
                                rank: ordinal(effort.overallRank),
                                effort: bestEffortLabel(effort.type),
                              }),
                  },
                ]
              : [];
          }),
  );
  const hasActivityAnalysis = $derived(activity.analysis !== null);
  const hasSplitHeartRate = $derived(
    activity.analysis?.splits.some((split) => split.avgHr != null) ?? false,
  );
  type HighlightRange = {
    startTime: number;
    endTime: number;
    label: string;
    pointTime?: number;
  };
  let highlightedRange = $state<HighlightRange | null>(null);
  let graphPointTime = $state<number | null>(null);
  /** The page has the whole track and the analysis already, and takes neither from a later answer. */
  const WITHOUT_GRAPHS = { track: "simplified", analysis: "none" } as const;
  async function refreshActivityDetail() {
    try {
      const detail = (await runRequest(
        activityControllerGetById(
          { id: data.activity.id, ...WITHOUT_GRAPHS },
          getSdkRequestOptions(),
        ),
      )) as unknown as ActivityDetail;
      updatedActivity = {
        ...(updatedActivity ?? {}),
        metrics: detail.metrics,
        images: detail.images,
      };
      updatedBestEfforts = detail.bestEfforts;
      keepMatches(detail);
    } catch {
      // Realtime events will continue to update the page after reconnecting.
    }
  }

  function keepMatches({ id, matchedRouteCount }: ActivityDetail) {
    if (matchedRouteCount !== null)
      foundMatches = { id, count: matchedRouteCount };
  }

  /** Takes only the matches: an event may already have brought newer best efforts than this answer has. */
  async function refreshMatches(id: string) {
    try {
      keepMatches(
        (await runRequest(
          activityControllerGetById(
            { id, ...WITHOUT_GRAPHS },
            getSdkRequestOptions(),
          ),
        )) as unknown as ActivityDetail,
      );
    } catch {
      // The next event asks again.
    }
  }

  // The event about the matches can come before the page listens, and there is none when many activities are matched
  // at once. So the page also asks by itself, twice and no more: the matches of some activities never come.
  $effect(() => {
    const { id } = data.activity;
    if (!awaitsMatches) return;
    const timers = [2_000, 10_000].map((delay) =>
      setTimeout(() => void refreshMatches(id), delay),
    );
    return () => timers.forEach(clearTimeout);
  });

  $effect(() => {
    const unsubscribe = subscribeToActivityEvents(
      data.eventsUrl,
      (event) => {
        if (event.activity.id !== activity.id) {
          return;
        }
        if (event.type === "activity.best-efforts.available") {
          updatedBestEfforts = event.activity.bestEfforts;
        } else if (event.type === "activity.updated") {
          updatedActivity = { ...(updatedActivity ?? {}), ...event.activity };
          // The server announces a photo that has become ready with this event, and the matches of the route.
          void refreshImages();
          if (awaitsMatches) void refreshMatches(activity.id);
        } else if (event.type === "activity.like.updated") {
          updatedActivity = {
            ...(updatedActivity ?? {}),
            likeCount: event.activity.likeCount,
          };
        }
      },
      (missedEvents) => {
        // The page has just been loaded with this data, unless the server was still computing some of it.
        if (
          missedEvents ||
          activity.metrics === null ||
          activity.bestEfforts === null
        )
          void refreshActivityDetail();
      },
    );
    // On an open connection, the event about what the server computed may have come while this page loaded.
    untrack(() => {
      if (
        activityEventsOpen(data.eventsUrl) &&
        (activity.metrics === null || activity.bestEfforts === null)
      )
        void refreshActivityDetail();
    });
    return unsubscribe;
  });

  function backToActivities(event: MouseEvent) {
    if (
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      page.state.fromActivityList
    ) {
      event.preventDefault();
      history.back();
    }
  }

  function startEditing() {
    draftName = activity.name ?? "";
    draftDescription = activity.description ?? "";
    draftSport = activity.sport;
    draftExcludeFromRankings = activity.excludeFromRankings;
    draftMapType = (activity.mapType as ActivityMapType | null) ?? null;
    draftTags = [...(activity.tags ?? [])];
    photosAtEdit = [...(activity.images ?? [])];
    draftPhotos = [...photosAtEdit];
    editError = "";
    editing = true;
    if (activity.strength) void loadWorkout(activity.strength.workoutId);
  }

  async function loadWorkout(id: string) {
    workoutDoc = null;
    draftBlocks = [];
    workoutLoad = "loading";
    try {
      const doc = (await runRequest(
        strengthControllerGet({ id }, getSdkRequestOptions()),
      )) as WorkoutDoc;
      workoutDoc = doc;
      draftBlocks = structuredClone(doc.workout.blocks);
      workoutLoad = "idle";
    } catch {
      workoutLoad = "failed";
    }
  }

  /** The set changes that turn the workout's blocks into the form's. */
  function setOps(workout: WorkoutDoc["workout"], blocks: Block[]): Op[] {
    const at = new Date().toISOString();
    const ops: Op[] = [];
    const upsert = (blockId: string, set: WorkoutSet) =>
      ops.push({
        ...set,
        type: Type8.SetUpsert,
        blockId,
        opId: uuid(),
        at,
        completedAt: set.completedAt ?? workout.endedAt,
      });
    for (const [index, block] of blocks.entries()) {
      const original = workout.blocks[index];
      const sets = new Map(block.sets.map((set) => [set.id, set]));
      for (const old of original.sets) {
        const next = sets.get(old.id);
        if (!next)
          ops.push({ type: Type9.SetDelete, id: old.id, opId: uuid(), at });
        else if (JSON.stringify(next) !== JSON.stringify(old))
          upsert(block.id, next);
        sets.delete(old.id);
      }
      for (const set of sets.values()) upsert(block.id, set);
    }
    return ops;
  }

  /*
  Saves the workout's sets, and its name and notes, which are the activity's name and description. Returns
  whether the sets changed, as the page then has to reload them.
  */
  async function saveWorkout(): Promise<boolean> {
    if (!workoutDoc) return false;
    const workout = workoutDoc.workout;
    const ops = setOps(workout, draftBlocks);
    const name = draftName.trim();
    const notes = draftDescription.trim() || null;
    if (!ops.length && name === workout.name && notes === workout.notes)
      return false;
    const doc = (await runRequest(
      strengthControllerEditFinished(
        {
          id: workout.id,
          workoutEditDto: { revision: workout.revision, name, notes, ops },
        },
        getSdkRequestOptions(),
      ),
    )) as WorkoutDoc;
    // The rest of the form is saved after this and can fail. A retry then starts from this revision.
    workoutDoc = doc;
    draftBlocks = structuredClone(doc.workout.blocks);
    return ops.length > 0;
  }

  async function loadLikers() {
    if (likers !== null || likersLoading) return;
    likersLoading = true;
    likersFailed = false;
    try {
      likers = await runRequest(
        socialControllerLikers({ id: activity.id }, getSdkRequestOptions()),
      );
    } catch {
      likersFailed = true;
    } finally {
      likersLoading = false;
    }
  }

  function bestEffortAchievement(
    effort: BestEffort,
  ): { rank: number; text: string } | null {
    const name = bestEffortRecordName(effort.type);
    if (effort.overallRank === 1) {
      return { rank: 1, text: t("new_best_all_time") };
    }
    if (effort.overallRank <= 3) {
      return {
        rank: effort.overallRank,
        text: t("new_ranked_best_all_time", {
          rank: ordinal(effort.overallRank),
        }),
      };
    }
    if (effort.yearRank === 1) {
      return { rank: 1, text: t("new_best_year", { year: effort.year }) };
    }
    if (effort.yearRank <= 3) {
      return {
        rank: effort.yearRank,
        text: t("new_ranked_best_year", {
          rank: ordinal(effort.yearRank),
          year: effort.year,
        }),
      };
    }
    return null;
  }

  function cancelEditing() {
    editing = false;
    editError = "";
    workoutDoc = null;
    draftBlocks = [];
  }

  function highlight(
    startTime: number,
    endTime: number,
    label: string,
    pointTime?: number,
  ) {
    if (
      highlightedRange?.startTime === startTime &&
      highlightedRange.endTime === endTime &&
      highlightedRange.pointTime === pointTime
    ) {
      return;
    }
    highlightedRange = { startTime, endTime, label, pointTime };
    graphPointTime = pointTime ?? null;
  }

  function highlightGraphPoint(point: { time: number } | null) {
    if (!point) {
      graphPointTime = null;
      return;
    }
    graphPointTime = point.time;
  }

  function clearHighlight() {
    highlightedRange = null;
    graphPointTime = null;
  }

  type BestEffort = NonNullable<ActivityDetail["bestEfforts"]>[number];

  function isEffortHighlighted(effort: BestEffort): boolean {
    return (
      highlightedRange?.label === bestEffortLabel(effort.type) &&
      highlightedRange.startTime === effort.startTime &&
      highlightedRange.endTime === effort.endTime
    );
  }

  // Hovering or focusing an effort row traces its stretch on the map and
  // the elevation profile.
  function effortHighlightHandlers(effort: BestEffort) {
    const show = () =>
      highlight(effort.startTime, effort.endTime, bestEffortLabel(effort.type));
    return {
      onpointerenter: show,
      onpointerleave: clearHighlight,
      onfocus: show,
      onblur: clearHighlight,
    };
  }

  function splitRate(distanceMeters: number, elapsedTime: number): string {
    return isCyclingEffort
      ? speed(distanceMeters / elapsedTime, data.unitSystem)
      : pace(distanceMeters / elapsedTime, data.unitSystem).replace(
          " min/",
          " /",
        );
  }

  const mapHighlight = $derived(
    highlightedRange || graphPointTime !== null
      ? {
          ...(highlightedRange ?? { startTime: 0, endTime: 0, label: "" }),
          pointTime: graphPointTime ?? highlightedRange?.pointTime,
        }
      : null,
  );

  async function saveMetadata(event: SubmitEvent) {
    event.preventDefault();
    saving = true;
    editError = "";
    let setsChanged = false;
    try {
      setsChanged = await saveWorkout();
    } catch (cause) {
      editError =
        (cause as { status?: number }).status === 409
          ? t("strength_edit_conflict")
          : t("could_not_save_activity");
      saving = false;
      return;
    }
    try {
      const updated = (await runRequest(
        activityControllerUpdateById(
          {
            id: activity.id,
            activityUpdateDto: {
              name: draftName.trim() || null,
              description: draftDescription.trim() || null,
              sport: draftSport as unknown as ActivityUpdateSport,
              excludeFromRankings: draftExcludeFromRankings,
              mapType:
                draftEffectiveMapType === draftSportMapType
                  ? null
                  : draftEffectiveMapType,
              tags: draftTags,
            } as never,
          },
          getSdkRequestOptions(),
        ),
      )) as unknown as Activity;
      // The answer has no photos, and those on the page can be newer than the ones it was loaded with.
      updatedActivity = { ...(updatedActivity ?? {}), ...updated };
      await savePhotos();
      editing = false;
      workoutDoc = null;
    } catch {
      editError = t("could_not_save_activity");
    } finally {
      saving = false;
      if (setsChanged) await invalidateAll();
    }
  }

  /** Deletes the photos the athlete removed in the editor, then gives the moved ones their new places. */
  async function savePhotos() {
    const changes = photoChanges(
      photosAtEdit,
      draftPhotos.map((photo) => photo.id),
    );
    if (!changes.remove.length && !changes.reorder.length) return;
    const activityId = activity.id;
    try {
      await sendPhotoChanges(changes, {
        remove: (imageId) =>
          runRequest(
            activityImageControllerDelete(
              { activityId, imageId },
              getSdkRequestOptions(),
            ),
          ),
        reorder: ({ id: imageId, sortOrder }) =>
          runRequest(
            activityImageControllerUpdate(
              { activityId, imageId, activityImageUpdateDto: { sortOrder } },
              getSdkRequestOptions(),
            ),
          ),
      });
    } finally {
      await refreshImages();
      // A retry after a failure starts from the photos the server has now.
      photosAtEdit = [...(activity.images ?? [])];
    }
  }

  /** Fetches the activity's ready photos and stops waiting for those among them. */
  async function refreshImages() {
    try {
      const images = (await runRequest(
        activityImageControllerList(
          { id: data.activity.id },
          getSdkRequestOptions(),
        ),
      )) as unknown as ActivityImage[];
      updatedActivity = { ...(updatedActivity ?? {}), images };
      processingPhotoIds = processingPhotoIds.filter(
        (id) => !images.some((image) => image.id === id),
      );
    } catch {
      // The next poll or realtime event tries again.
    }
  }

  /** Checks every two seconds for two minutes for the photos still being processed. */
  function waitForPhotos(attempt = 0) {
    clearTimeout(photoPoll);
    if (left || processingPhotoIds.length === 0) return;
    if (attempt >= 60) {
      processingPhotoIds = [];
      photoError = t("photos_not_processed");
      return;
    }
    photoPoll = setTimeout(async () => {
      await refreshImages();
      waitForPhotos(attempt + 1);
    }, 2_000);
  }

  $effect(() => () => {
    left = true;
    clearTimeout(photoPoll);
  });

  /** Sends the photos. `before` holds the ones an earlier try failed on for good, which the message keeps naming. */
  async function uploadPhotos(photos: PickedPhoto[], before?: FailedPhotos) {
    if (photos.length === 0) return;
    // Every photo goes to this activity, also when the athlete opens another one meanwhile.
    const { id } = activity;
    uploadingPhotos = true;
    photoError = "";
    failedPhotos = null;
    const uploaded: string[] = [];
    try {
      const failed = await sendPhotos(photos, async (file) => {
        const image = (await runRequest(
          activityImageControllerUpload(
            { id, filename: file.name, body: file },
            getSdkRequestOptions(),
          ),
        )) as unknown as ActivityImage;
        uploaded.push(image.id);
      });
      failedPhotos = {
        ...failed,
        tooLarge: [...(before?.tooLarge ?? []), ...failed.tooLarge],
        refused: [...(before?.refused ?? []), ...failed.refused],
        blocked: failed.blocked ?? before?.blocked,
      };
    } finally {
      uploadingPhotos = false;
      if (photoInput) photoInput.value = "";
    }
    processingPhotoIds = [...new Set([...processingPhotoIds, ...uploaded])];
    await refreshImages();
    waitForPhotos();
  }

  function photoNames(photos: PickedPhoto[]) {
    const shown = photos.slice(0, 5).map(({ label }) => label);
    const names = shown.join(", ");
    const count = photos.length - shown.length;
    return count ? t("photos_and_more", { photos: names, count }) : names;
  }

  const failedPhotosText = $derived.by(() => {
    if (!failedPhotos) return "";
    const { tooLarge, refused, blocked, unsent } = failedPhotos;
    return [
      tooLarge.length &&
        t("photos_too_large", { photos: photoNames(tooLarge) }),
      refused.length && t("photos_refused", { photos: photoNames(refused) }),
      blocked &&
        (blocked.ray
          ? t("photo_blocked_ray", { ray: blocked.ray })
          : t("photo_blocked")),
      unsent.length && t("photos_not_uploaded", { photos: photoNames(unsent) }),
    ]
      .filter(Boolean)
      .join(" ");
  });

  /** Sends picked photos through the photo upload and videos through the chunked video upload. */
  function addMedia(files: File[]) {
    if (photoInput) photoInput.value = "";
    const { images, videos } = splitMedia(files, videoSupport.extensions);
    const errors: string[] = [];
    if (videos.length > 0 && !videoSupport.enabled)
      errors.push(t("videos_not_supported"));
    else
      for (const file of videos) {
        const error = videoUploads.add(activity.id, file, videoSupport);
        if (error) errors.push(error);
      }
    videoError = [...new Set(errors)].join(" ");
    void uploadPhotos(
      pickedPhotos(images, (number) => t("photo_number", { number })),
    );
  }

  async function deleteActivity() {
    if (!window.confirm(t("delete_activity_confirmation_prompt"))) {
      return;
    }

    deleting = true;
    editError = "";
    try {
      await runRequest(
        activityControllerDeleteById(
          { id: activity.id },
          getSdkRequestOptions(),
        ),
      );
      await goto("/");
    } catch {
      editError = t("could_not_delete_activity");
      deleting = false;
    }
  }
</script>

<svelte:head><title>{activityName(activity)} · Kondis</title></svelte:head>

{#snippet medal(rank: number, small = false)}
  <span
    class={[
      "relative grid shrink-0 place-items-center",
      small ? "size-7" : "size-8",
      rank === 1
        ? "text-medal-gold"
        : rank === 2
          ? "text-medal-silver"
          : "text-medal-bronze",
    ]}
    aria-hidden="true"
  >
    <Medal size={small ? 26 : 30} strokeWidth={1.75} />
    <small
      class="absolute top-[0.95rem] text-[9px] leading-none font-semibold text-kumo-default"
      >{rank === 1 ? "PR" : rank}</small
    >
  </span>
{/snippet}

{#snippet sendPhotosAgain()}
  <Banner.Action
    variant="secondary"
    onclick={() =>
      failedPhotos && void uploadPhotos(failedPhotos.unsent, failedPhotos)}
    >{t("try_again")}</Banner.Action
  >
{/snippet}

{#snippet mapTypePreview(type: ActivityMapType)}
  {@const trail = "M5 21c4-9 9-12 13-6s7 7 11-2 6-7 10-3"}
  <svg
    class="h-8 w-12 shrink-0 overflow-hidden rounded-md"
    viewBox="0 0 44 28"
    aria-hidden="true"
  >
    {#if type === ActivityMapType.Heatmap}
      <defs>
        <linearGradient id="map-type-heat" x1="0" x2="1">
          <stop offset="0" stop-color="#ec622b" />
          <stop offset="0.35" stop-color="#d68e41" />
          <stop offset="0.7" stop-color="#b59f48" />
          <stop offset="1" stop-color="#968c3e" />
        </linearGradient>
      </defs>
      <rect width="44" height="28" fill="#1d1b19" />
      <path
        d={trail}
        fill="none"
        stroke="#47200b"
        stroke-width="5"
        stroke-linecap="round"
      />
      <path
        d={trail}
        fill="none"
        stroke="url(#map-type-heat)"
        stroke-width="3"
        stroke-linecap="round"
      />
    {:else}
      <rect width="44" height="28" fill="var(--surface-muted)" />
      <path
        d={trail}
        fill="none"
        stroke="#fff"
        stroke-width="4"
        stroke-linecap="round"
      />
      <path
        d={trail}
        fill="none"
        stroke="var(--chart-route)"
        stroke-width="2"
        stroke-linecap="round"
      />
    {/if}
  </svg>
{/snippet}

{#snippet splitsTable(withUnits: boolean)}
  {@const splits = activity.analysis?.splits ?? []}
  {@const columns = hasSplitHeartRate
    ? "grid-cols-[3rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]"
    : "grid-cols-[3rem_minmax(0,1fr)_minmax(0,1fr)]"}
  <LayerCard
    as="section"
    class="splits-section max-h-[34rem] overflow-y-auto"
    aria-label={t("activity_kilometre_splits")}
  >
    <div
      class="text-base"
      role="table"
      aria-label={t("activity_kilometre_splits")}
    >
      <div
        class={`sticky top-0 grid ${columns} gap-3 border-b border-kumo-line bg-kumo-elevated px-4 py-2 text-xs font-semibold text-kumo-subtle`}
        role="row"
      >
        <div role="columnheader">{t("kilometre_abbreviation")}</div>
        <div role="columnheader">
          {isCyclingEffort ? t("speed") : t("pace")}
        </div>
        {#if hasSplitHeartRate}<div role="columnheader">
            {withUnits ? t("heart_rate") : t("heart_rate_column")}
          </div>{/if}
        <div class="text-right" role="columnheader">
          {t("elevation_short")}
        </div>
      </div>
      {#each splits as split, index}
        {@const splitLabel =
          index === splits.length - 1 && split.distance < 995
            ? (split.distance / 1000).toFixed(2)
            : `${index + 1}`}
        {@const active =
          highlightedRange?.startTime === split.startTime &&
          highlightedRange?.endTime === split.endTime}
        <div
          class={[
            `grid ${columns} cursor-default gap-3 border-b border-kumo-hairline px-4 py-2 tabular-nums outline-none last:border-b-0 focus-visible:bg-kumo-tint`,
            active ? "bg-signal-soft" : "hover:bg-kumo-tint",
          ]}
          role="row"
          tabindex="0"
          onpointerenter={() =>
            highlight(split.startTime, split.endTime, `KM ${splitLabel}`)}
          onpointerleave={clearHighlight}
          onfocus={() =>
            highlight(split.startTime, split.endTime, `KM ${splitLabel}`)}
          onblur={clearHighlight}
        >
          <div class="font-semibold" role="cell">{splitLabel}</div>
          <div role="cell">{splitRate(split.distance, split.elapsedTime)}</div>
          {#if hasSplitHeartRate}<div role="cell">
              {split.avgHr == null
                ? "—"
                : withUnits
                  ? `${split.avgHr} bpm`
                  : `${split.avgHr}`}
            </div>{/if}
          <div class="text-right text-kumo-subtle" role="cell">
            {elevation(split.elevationChange, data.unitSystem)}
          </div>
        </div>
      {/each}
    </div>
  </LayerCard>
{/snippet}

<div class="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-10">
  <header class="grid gap-5 pb-8">
    <a
      class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
      href="/"
      data-sveltekit-preload-data="hover"
      onclick={backToActivities}
      ><ArrowLeft size={16} /> {t("all_activities")}</a
    >
    <div class="flex flex-wrap items-start gap-x-4 gap-y-3">
      <UserAvatar
        name={activity.athlete ? userDisplayName(activity.athlete) : t("you")}
        src={activity.athlete?.avatarUrl}
        size={48}
      />
      <div class="grid min-w-0 flex-1 basis-64 gap-1.5">
        <h1 class="text-3xl font-semibold text-balance sm:text-4xl">
          {activityName(activity)}
        </h1>
        <p
          class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-base text-kumo-subtle"
        >
          {#if activity.athlete}<span class="font-medium text-kumo-default"
              >{userDisplayName(activity.athlete)}</span
            >{/if}
          <span>{localDate(activity.startedAt)}</span><span
            >{localTime(activity.startedAt)}</span
          >
          <span
            class="inline-flex"
            role="img"
            aria-label={activityTypeLabel(data.activityTypes, activity.sport)}
            ><Icon size={17} strokeWidth={1.75} /></span
          >
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        {#if canEditCurrentActivity}
          <Button
            variant="secondary"
            icon={Pencil}
            onclick={startEditing}
            aria-label={t("edit_activity_metadata")}>{t("edit")}</Button
          >
          <Button
            variant="secondary"
            icon={ImagePlus}
            disabled={uploadingPhotos}
            onclick={() => photoInput?.click()}
            >{videoSupport.enabled
              ? t("add_photos_and_videos")
              : t("add_photos")}</Button
          >
          <input
            bind:this={photoInput}
            class="hidden"
            type="file"
            accept={mediaAccept(videoSupport)}
            multiple
            data-testid="activity-photo-input"
            onchange={(event) =>
              addMedia([...(event.currentTarget.files ?? [])])}
          />
          {#key activity.id}
            <StravaExportButton
              activityId={activity.id}
              bind:notice={stravaNotice}
            />
          {/key}
        {/if}
        <div role="group" aria-label={t("activity_likes")}>
          <Popover
            bind:open={likersOpen}
            openOnHover
            delay={150}
            side="bottom"
            align="end"
            class="w-60 gap-1 p-2"
            onOpenChange={(open: boolean) => {
              if (open) void loadLikers();
            }}
          >
            {#snippet trigger(props)}
              <Button
                {...props}
                class="!text-like tabular-nums"
                aria-label={t("show_people_who_liked")}
                ><Heart size={16} fill="currentColor" />
                {activity.likeCount ?? 0}</Button
              >
            {/snippet}
            <strong class="px-2 pt-1 text-base font-semibold text-kumo-subtle"
              >{t("likes_label")}</strong
            >
            {#if likersLoading}
              <span class="px-2 py-1.5 text-base text-kumo-subtle"
                >{t("loading")}</span
              >
            {:else if likersFailed}
              <span class="px-2 py-1.5 text-base text-kumo-danger" role="alert"
                >{t("could_not_load_likers")}</span
              >
            {:else if likers?.length}
              {#each likers as liker}
                <a
                  class="flex items-center gap-2 rounded-md px-2 py-1.5 text-base hover:bg-kumo-tint"
                  href={`/people/${liker.id}`}
                >
                  <UserAvatar
                    name={userDisplayName(liker)}
                    src={liker.avatarUrl}
                    size={26}
                  />
                  {userDisplayName(liker)}
                </a>
              {/each}
            {:else}
              <span class="px-2 py-1.5 text-base text-kumo-subtle"
                >{t("no_likes_yet")}</span
              >
            {/if}
          </Popover>
        </div>
      </div>
    </div>

    {#if stravaNotice}
      <Banner
        variant={stravaNotice.variant}
        title={stravaNotice.title}
        description={stravaNotice.description}
      >
        {#snippet action()}
          <Banner.Action href="/settings/strava" variant="secondary"
            >{t("strava_settings")}</Banner.Action
          >
        {/snippet}
      </Banner>
    {/if}

    {#if editing}
      <LayerCard as="form" class="grid gap-5 px-5 py-4" onsubmit={saveMetadata}>
        <div class="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Input
            label={t("name")}
            bind:value={draftName}
            maxlength={activity.strength ? 100 : 200}
            required={Boolean(activity.strength)}
            placeholder={t("activity_name")}
          />
          <div class="grid gap-2">
            <label
              id="activity-type-label"
              class="text-base font-medium"
              for="activity-type">{t("activity_type")}</label
            >
            <Select
              id="activity-type"
              aria-labelledby="activity-type-label"
              bind:value={draftSport}
              options={activityTypeOptionsList}
              onValueChange={() => {
                if (!["run", "trail_run", "virtual_run"].includes(draftSport))
                  draftTags = draftTags.filter((tag) => tag !== "long_run");
              }}
            />
          </div>
        </div>
        <InputArea
          label={t("description")}
          bind:value={draftDescription}
          rows={4}
          maxlength={activity.strength ? 4000 : 10000}
          placeholder={t("activity_description_placeholder")}
        />
        {#if activity.strength}
          <fieldset class="grid gap-2">
            <legend class="mb-2 text-base font-medium">
              {t("strength_sets_and_weights")}
            </legend>
            {#if workoutDoc}
              <SetsEditor
                bind:blocks={draftBlocks}
                exercises={workoutDoc.context.exercises}
              />
            {:else if workoutLoad === "failed"}
              <p class="text-base text-kumo-danger" role="alert">
                {t("strength_sets_load_failed")}
              </p>
            {:else}
              <p class="text-base text-kumo-subtle">{t("loading")}</p>
            {/if}
          </fieldset>
        {/if}
        <fieldset class="grid gap-2">
          <legend class="mb-2 text-base font-medium">{t("tags")}</legend>
          <div class="flex flex-wrap gap-2">
            {#each availableTags as tag}
              <label
                class={[
                  "inline-flex h-8 items-center rounded-full px-3 text-base font-medium ring has-focus-visible:outline-2 has-focus-visible:outline-kumo-focus",
                  draftTags.includes(tag)
                    ? "bg-signal-soft text-signal-text ring-signal"
                    : "bg-kumo-base text-kumo-default ring-kumo-line hover:bg-kumo-tint",
                ]}
              >
                <input
                  class="sr-only"
                  type="checkbox"
                  checked={draftTags.includes(tag)}
                  onchange={(event) =>
                    (draftTags = (event.currentTarget as HTMLInputElement)
                      .checked
                      ? [...draftTags, tag]
                      : draftTags.filter((value) => value !== tag))}
                />
                {tagLabels[tag]}
              </label>
            {/each}
          </div>
        </fieldset>
        {#if hasGpsRoute}
          <fieldset class="grid gap-2">
            <legend class="mb-2 text-base font-medium">{t("map_type")}</legend>
            <div class="flex flex-wrap gap-2">
              {#each mapTypeOptions as option}
                {@const selected = draftEffectiveMapType === option.value}
                <label
                  class={[
                    "inline-flex h-12 cursor-pointer items-center gap-3 rounded-lg py-2 pr-4 pl-2 text-base font-medium ring has-focus-visible:outline-2 has-focus-visible:outline-kumo-focus",
                    selected
                      ? "bg-signal-soft text-signal-text ring-signal"
                      : "bg-kumo-base text-kumo-default ring-kumo-line hover:bg-kumo-tint",
                  ]}
                >
                  <input
                    class="sr-only"
                    type="radio"
                    name="map-type"
                    value={option.value}
                    checked={selected}
                    onchange={() => (draftMapType = option.value)}
                  />
                  {@render mapTypePreview(option.value)}
                  {option.label}
                </label>
              {/each}
            </div>
          </fieldset>
        {/if}
        {#if photosAtEdit.length > 0}
          <ActivityPhotoEditor
            bind:photos={draftPhotos}
            hadPhotos={photosAtEdit.length > 0}
            disabled={saving || deleting}
          />
        {/if}
        <Checkbox
          label={t("exclude_from_rankings")}
          checked={draftExcludeFromRankings}
          onCheckedChange={(checked) => (draftExcludeFromRankings = checked)}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary-destructive"
            icon={Trash2}
            onclick={deleteActivity}
            disabled={saving || deleting}
            >{deleting ? t("deleting") : t("common_delete")}</Button
          >
          <span class="flex-1"></span>
          <Button
            variant="ghost"
            icon={X}
            onclick={cancelEditing}
            disabled={saving || deleting}>{t("common_cancel")}</Button
          >
          <Button
            type="submit"
            variant="primary"
            icon={Check}
            disabled={saving ||
              deleting ||
              (workoutDoc !== null &&
                !draftBlocks.some(({ sets }) => sets.length))}
            >{saving ? t("saving") : t("common_save")}</Button
          >
        </div>
        {#if editError}<Banner variant="error" text={editError} />{/if}
      </LayerCard>
    {/if}

    {#if activity.tags?.length}<div
        class="flex flex-wrap gap-1.5"
        aria-label={t("activity_tags")}
      >
        {#each activity.tags as tag}<span
            class="activity-tag rounded-full bg-kumo-tint px-2.5 py-0.5 text-base font-medium"
            >{tagLabels[tag]}</span
          >{/each}
      </div>{/if}
    {#if activity.description}<p
        class="max-w-prose text-base whitespace-pre-line text-kumo-default"
      >
        {activity.description}
      </p>{/if}
  </header>

  {#if activity.strength}
    {@const summary = activity.strength}
    <dl class="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {#each [{ label: t("strength_duration"), value: duration(summary.durationSeconds) }, { label: t("strength_sets"), value: summary.setCount }, { label: t("strength_volume"), value: formatWeightIn(summary.volumeKg, summary.weightUnit ?? appWeightUnit(data.unitSystem)) }, { label: t("strength_record"), value: summary.recordCount }] as stat}
        <div class="border-l border-kumo-hairline pl-3">
          <dt class="text-sm text-kumo-subtle">{stat.label}</dt>
          <dd class="text-xl font-semibold tabular-nums">{stat.value}</dd>
        </div>
      {/each}
    </dl>
  {:else}
    <ActivityMetrics
      {activity}
      settings={activitySettings}
      unitSystem={data.unitSystem}
    />
  {/if}

  {#if uploadingPhotos || processingPhotoIds.length > 0}
    <p class="mt-6 text-base text-kumo-subtle" role="status">
      {uploadingPhotos ? t("uploading_photos") : t("processing_photos")}
    </p>
  {/if}
  {#if photoError}
    <div class="mt-6"><Banner variant="error" text={photoError} /></div>
  {/if}
  {#if failedPhotosText}
    <div class="mt-6 wrap-anywhere">
      <Banner
        variant="error"
        title={failedPhotosText}
        action={failedPhotos?.canRetry ? sendPhotosAgain : undefined}
      />
    </div>
  {/if}
  {#if videoError}
    <div class="mt-6"><Banner variant="error" text={videoError} /></div>
  {/if}
  <PendingVideoTiles videos={pendingVideos} />
  <ActivityImageGallery images={activity.images} />

  {#if activity.strength}
    <div id="records" class="scroll-mt-24">
      {#if data.strengthSession}
        <LoggedSets
          blocks={data.strengthSession.blocks}
          unitSystem={data.unitSystem}
          summary={activity.strength}
          bestsFrom={canEditCurrentActivity ? activity.id : null}
        />
      {:else}
        <WorkoutLifts
          summary={activity.strength}
          unitSystem={data.unitSystem}
          limit={Infinity}
          bestsFrom={canEditCurrentActivity ? activity.id : null}
        />
      {/if}
    </div>
  {:else if hasGpsRoute}
    {@const withSplits =
      !isCyclingEffort &&
      hasActivityAnalysis &&
      (activity.analysis?.splits.length ?? 0) > 0}
    <div
      class={[
        "mt-6 grid gap-4",
        withSplits && "lg:grid-cols-[19rem_minmax(0,1fr)]",
      ]}
    >
      {#if withSplits}
        <div class="max-lg:order-2">{@render splitsTable(false)}</div>
      {/if}
      <LayerCard
        as="section"
        class="relative h-[min(65vh,34rem)] min-h-80 overflow-hidden"
        aria-label={t("activity_route_map")}
      >
        {#key mapStyle}
          <RouteMap
            coordinates={activity.track?.coordinates ?? null}
            mode={mapStyle}
            route={activity.analysis?.route ?? activity.heatmapRoute ?? []}
            medals={mapMedals}
            highlight={mapHighlight}
            onPointHover={highlightGraphPoint}
          />
        {/key}
        {#if mapStyle === ActivityMapType.Heatmap && (activity.analysis?.route ?? activity.heatmapRoute ?? []).length >= 2}
          <div
            class="absolute bottom-3 left-3 z-[500] flex items-center gap-2.5 rounded-md bg-kumo-base/90 px-2.5 py-1 text-base font-medium shadow-xs ring ring-kumo-line backdrop-blur"
            role="img"
            aria-label={t("heatmap_legend")}
          >
            <span>{t("heatmap_less_time")}</span>
            <i
              class="h-2 w-20 rounded-full"
              style:background-image={heatGradientCss()}
            ></i>
            <span>{t("heatmap_more_time")}</span>
          </div>
        {:else if activity.track && mapStyle === ActivityMapType.Route}
          <div
            class="absolute bottom-3 left-3 z-[500] flex gap-3 rounded-md bg-kumo-base/90 px-2.5 py-1 text-base font-medium shadow-xs ring ring-kumo-line backdrop-blur"
          >
            <span class="inline-flex items-center gap-1.5"
              ><i
                class="route-endpoint route-endpoint-start route-endpoint-legend"
              ></i>
              {t("start")}</span
            ><span class="inline-flex items-center gap-1.5"
              ><i
                class="route-endpoint route-endpoint-finish route-endpoint-legend"
              ></i>
              {t("route_finish")}</span
            >
          </div>
        {/if}
      </LayerCard>
      {#if hasActivityAnalysis}
        <div class="lg:col-span-full">
          <ActivityProfile
            points={activity.analysis?.profile ?? []}
            unitSystem={data.unitSystem}
            selection={highlightedRange}
            pointTime={graphPointTime}
            onPointHover={highlightGraphPoint}
          />
        </div>
      {/if}
    </div>
  {/if}

  {#if !hasGpsRoute && activity.location}
    <LayerCard
      as="section"
      class="mt-6 h-64 overflow-hidden sm:h-72"
      aria-label={t("activity_location_map")}
    >
      {#key `${activity.location.latitude},${activity.location.longitude}`}
        <LocationMap location={activity.location} />
      {/key}
    </LayerCard>
  {/if}

  {#if !isCyclingEffort && !hasGpsRoute && hasActivityAnalysis && activity.analysis && activity.analysis.splits.length > 0}
    <div class="mt-6 max-w-md">{@render splitsTable(true)}</div>
  {/if}

  {#if activity.matchedRouteCount !== null && activity.matchedRouteCount > 1}
    <LayerCard
      as="section"
      class="mt-8 flex flex-wrap items-center gap-4 px-5 py-4"
    >
      <span
        class="grid size-11 shrink-0 place-items-center rounded-lg bg-signal-soft text-signal-text"
        ><MapPinned size={22} strokeWidth={1.75} /></span
      >
      <div class="grid min-w-0 flex-1 basis-60 gap-1">
        <h2 class="text-lg font-semibold">
          {t("activities_on_route", { count: activity.matchedRouteCount })}
        </h2>
        <p class="text-base text-kumo-subtle">{t("compare_matched_efforts")}</p>
      </div>
      <LinkButton
        variant="secondary"
        href={`/activities/${activity.id}/matched-routes`}
        >{t("view_matched", {
          activities: isCyclingEffort ? t("matched_rides") : t("matched_runs"),
        })}
        <ChevronRight size={16} /></LinkButton
      >
    </LayerCard>
  {/if}

  {#if activity.bestEfforts && activity.bestEfforts.length > 0}
    {@const effortColumns = hasBestEffortHeartRate
      ? "grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))]"
      : "grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))]"}
    <section
      id={activity.strength ? undefined : "records"}
      class="mt-10 grid scroll-mt-24 gap-3"
    >
      <div class="grid gap-1.5">
        <h2 class="text-lg font-semibold">{t("best_efforts")}</h2>
        {#if excludedFromRankings}<p class="text-base text-kumo-subtle">
            {t("excluded_from_rankings_note")}
          </p>{/if}
      </div>
      {#if recordBestEfforts.length > 0}
        <LayerCard class="overflow-x-auto">
          <div
            class="min-w-[24rem] text-base"
            role="table"
            aria-label={t("ride_record_efforts")}
          >
            <div
              class="grid grid-cols-[minmax(0,1.6fr)_minmax(0,3fr)] gap-3 border-b border-kumo-line bg-kumo-elevated px-4 py-2 text-xs font-semibold text-kumo-subtle"
              role="row"
            >
              <div role="columnheader">{t("effort_record_column")}</div>
              <div role="columnheader">{t("effort_result_column")}</div>
            </div>
            {#each recordBestEfforts as effort}
              {@const achievement = excludedFromRankings
                ? null
                : bestEffortAchievement(effort)}
              {@const climb = effort.type === "biggest_climb"}
              {@const active = climb && isEffortHighlighted(effort)}
              <a
                class={[
                  "grid grid-cols-[minmax(0,1.6fr)_minmax(0,3fr)] items-center gap-3 border-b border-kumo-hairline px-4 py-2.5 tabular-nums last:border-b-0",
                  active ? "bg-signal-soft" : "hover:bg-kumo-tint",
                ]}
                role="row"
                href={`/best-efforts/ride/${effort.type}`}
                aria-label={`${bestEffortLabel(effort.type)}${achievement ? `. ${achievement.text}` : ""}. ${t("view_best_effort_history")}`}
                {...climb ? effortHighlightHandlers(effort) : {}}
              >
                <div class="flex min-w-0 items-center gap-2.5" role="cell">
                  {#if achievement}
                    {@render medal(achievement.rank)}
                  {:else if hasBestEffortAchievements}
                    <span class="size-8 shrink-0" aria-hidden="true"></span>
                  {/if}
                  <span class="grid min-w-0 gap-0.5">
                    <strong class="font-semibold"
                      >{bestEffortLabel(effort.type)}</strong
                    >
                    {#if achievement}<small
                        class="truncate text-base text-kumo-subtle"
                        >{achievement.text}</small
                      >{/if}
                  </span>
                </div>
                <div role="cell">
                  {effort.type === "longest_ride"
                    ? distance(effort.value, data.unitSystem)
                    : elevation(effort.value, data.unitSystem)}
                  {#if climb}<span class="text-kumo-subtle">
                      {t("effort_climb_duration", {
                        duration: effortDuration(effort.elapsedTime),
                      })}</span
                    >{/if}
                </div>
              </a>
            {/each}
          </div>
        </LayerCard>
      {/if}
      {#if distanceBestEfforts.length > 0}
        <LayerCard class="overflow-x-auto">
          <div
            class="min-w-[34rem] text-base"
            role="table"
            aria-label={t("distance_best_efforts")}
          >
            <div
              class={`grid ${effortColumns} gap-3 border-b border-kumo-line bg-kumo-elevated px-4 py-2 text-xs font-semibold text-kumo-subtle`}
              role="row"
            >
              <div role="columnheader">{t("distance")}</div>
              <div role="columnheader">{t("time")}</div>
              <div role="columnheader">
                {isCyclingEffort ? t("speed") : t("pace")}
              </div>
              {#if hasBestEffortHeartRate}<div role="columnheader">
                  {t("heart_rate")}
                </div>{/if}
              <div class="text-right" role="columnheader">
                {t("elevation_short")}
              </div>
            </div>
            {#each distanceBestEfforts as effort}
              {@const achievement = excludedFromRankings
                ? null
                : bestEffortAchievement(effort)}
              {@const active = isEffortHighlighted(effort)}
              <a
                class={[
                  `grid ${effortColumns} items-center gap-3 border-b border-kumo-hairline px-4 py-2.5 tabular-nums last:border-b-0`,
                  active ? "bg-signal-soft" : "hover:bg-kumo-tint",
                ]}
                role="row"
                href={`/best-efforts/${isCyclingEffort ? "ride" : "run"}/${effort.type}`}
                aria-label={`${bestEffortLabel(effort.type)}${achievement ? `. ${achievement.text}` : ""}. ${t("view_best_effort_history")}`}
                {...effortHighlightHandlers(effort)}
              >
                <div class="flex min-w-0 items-center gap-2.5" role="cell">
                  {#if achievement}
                    {@render medal(achievement.rank)}
                  {:else if hasBestEffortAchievements}
                    <span class="size-8 shrink-0" aria-hidden="true"></span>
                  {/if}
                  <span class="grid min-w-0 gap-0.5">
                    <strong class="font-semibold"
                      >{bestEffortLabel(effort.type)}</strong
                    >
                    {#if achievement}<small
                        class="truncate text-base text-kumo-subtle"
                        >{achievement.text}</small
                      >{/if}
                  </span>
                </div>
                <div role="cell">{effortDuration(effort.elapsedTime)}</div>
                <div role="cell">
                  {isCyclingEffort
                    ? speed(
                        effort.distance / effort.elapsedTime,
                        data.unitSystem,
                      )
                    : pace(
                        effort.distance / effort.elapsedTime,
                        data.unitSystem,
                      )}
                </div>
                {#if hasBestEffortHeartRate}<div role="cell">
                    {effort.avgHr == null ? "—" : `${effort.avgHr} bpm`}
                  </div>{/if}
                <div class="text-right text-kumo-subtle" role="cell">
                  {elevation(effort.elevationChange, data.unitSystem)}
                </div>
              </a>
            {/each}
          </div>
        </LayerCard>
      {/if}
      {#if powerBestEfforts.length > 0}
        <LayerCard class="overflow-x-auto">
          <div
            class="min-w-[28rem] text-base"
            role="table"
            aria-label={t("power_best_efforts")}
          >
            <div
              class="grid grid-cols-[3rem_repeat(3,minmax(0,1fr))] gap-3 border-b border-kumo-line bg-kumo-elevated px-4 py-2 text-xs font-semibold text-kumo-subtle"
              role="row"
            >
              <div role="columnheader"></div>
              <div role="columnheader">{t("time")}</div>
              <div role="columnheader">{t("power")}</div>
              <div class="text-right" role="columnheader">
                {t("elevation_short")}
              </div>
            </div>
            {#each powerBestEfforts as effort}
              {@const achievement = excludedFromRankings
                ? null
                : bestEffortAchievement(effort)}
              {@const active = isEffortHighlighted(effort)}
              <a
                class={[
                  "grid grid-cols-[3rem_repeat(3,minmax(0,1fr))] items-center gap-3 border-b border-kumo-hairline px-4 py-2.5 tabular-nums last:border-b-0",
                  active ? "bg-signal-soft" : "hover:bg-kumo-tint",
                ]}
                role="row"
                href={`/best-efforts/ride/${effort.type}`}
                aria-label={`${bestEffortLabel(effort.type)}${achievement ? `. ${achievement.text}` : ""}. ${t("view_best_effort_history")}`}
                {...effortHighlightHandlers(effort)}
              >
                <div role="cell">
                  {#if achievement}{@render medal(achievement.rank)}{/if}
                </div>
                <div class="font-semibold" role="cell">
                  {powerDurationLabel(effort.type)}
                </div>
                <div role="cell">{Math.round(effort.value)} W</div>
                <div class="text-right text-kumo-subtle" role="cell">
                  {elevation(effort.elevationChange, data.unitSystem)}
                </div>
              </a>
            {/each}
          </div>
        </LayerCard>
      {/if}
    </section>
  {/if}
</div>
<ActivityComments
  {activity}
  eventsUrl={data.eventsUrl}
  viewerId={data.user?.id}
  viewerName={data.user ? userDisplayName(data.user) : t("you")}
  viewerAvatarUrl={data.user?.avatarUrl}
/>
