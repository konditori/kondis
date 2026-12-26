import type {
  ActivityDtoOutput,
  LiveActivityDtoOutput,
} from "@kondis/sdk/effect";
import type { ActivityType_Output } from "#lib/api.ts";

export type ActivityType = ActivityType_Output;
export type ActivityTag =
  | "race"
  | "long_run"
  | "commute"
  | "workout"
  | "competition"
  | "recovery"
  | "with_pet"
  | "with_kid"
  | "for_a_cause";

export type Activity = {
  id: string;
  uploadFileName?: string;
  userId?: string | null;
  athlete?: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
  likeCount?: number;
  commentCount?: number;
  viewerLiked?: boolean;
  sport: ActivityType;
  name: string | null;
  description: string | null;
  excludeFromRankings: boolean;
  /** Null follows the sport's default map type. */
  mapType: "route" | "heatmap" | null;
  tags: ActivityTag[];
  startedAt: string;
  timezoneOffsetMinutes: number | null;
  /** Where the activity took place: its first GPS fix, or where a strength workout was done. */
  location: ActivityDtoOutput["location"];
  metrics: {
    elapsedTime: number;
    movingTime: number | null;
    distance: number | null;
    elevationGain: number | null;
    elevationLoss: number | null;
    avgSpeed: number | null;
    maxSpeed: number | null;
    avgHr: number | null;
    maxHr: number | null;
    avgCadence: number | null;
    maxCadence: number | null;
    avgPower: number | null;
    maxPower: number | null;
    normalizedPower: number | null;
    calories: number | null;
  } | null;
  createdAt: string;
  updatedAt: string;
  track: { type: "LineString"; coordinates: [number, number][] } | null;
  images: ActivityImage[];
  topBestEfforts?:
    | {
        type: string;
        value: number;
        overallRank: number;
        yearRank: number;
      }[]
    | null;
  achievementCount?: number | null;
  strength?: ActivityDtoOutput["strength"];
};

/** What a media item is. Servers from before videos leave it out: treat that as an image. */
export type ActivityMediaKind = "image" | "video";

export type ActivityImageStatus =
  "uploading" | "pending" | "processing" | "ready" | "failed";

/** A photo or a video of an activity. Videos share the photo endpoints and sort order. */
export type ActivityImage = {
  id: string;
  kind?: ActivityMediaKind;
  caption: string | null;
  sortOrder: number;
  width: number | null;
  height: number | null;
  /** How long a video plays, in milliseconds; null for photos. */
  durationMs?: number | null;
  status: ActivityImageStatus;
  /** How far a video's conversion has come, 0 to 1, while it is processing. */
  progress?: number | null;
  /** Why a video's processing failed, for its owner. */
  error?: string | null;
  thumbnail: string | null;
  /** The size for cards; null or missing for photos and servers from before it. */
  medium?: string | null;
  preview: string | null;
  original: string | null;
  /** The playable MP4 of a ready video. */
  video?: string | null;
};

export type ActivityPage = {
  activities: Activity[];
  nextCursor: string | null;
  total: number;
};

export type ActivityDetail = Activity & {
  images: ActivityImage[];
  matchedRouteCount: number | null;
  analysis: {
    splits: {
      distance: number;
      elapsedTime: number;
      startTime: number;
      endTime: number;
      avgHr: number | null;
      elevationChange: number | null;
    }[];
    profile: {
      distance: number;
      time: number;
      altitude: number;
      heartRate: number | null;
    }[];
    route: { time: number; coordinate: [number, number] }[];
  } | null;
  /** Timed route for a heatmap when there is no analysis to carry it. */
  heatmapRoute: { time: number; coordinate: [number, number] }[] | null;
  bestEfforts:
    | {
        type: string;
        value: number;
        distance: number;
        elapsedTime: number;
        startTime: number;
        endTime: number;
        avgHr: number | null;
        elevationChange: number | null;
        overallRank: number;
        year: number;
        yearRank: number;
      }[]
    | null;
};

export type MatchedRouteHistory = {
  sourceActivityId: string;
  activities: Activity[] | null;
};

export type BestEffortSport = "run" | "ride";
export type BestEffortValueKind =
  "duration" | "distance" | "elevation" | "power";

export type BestEffortHistory = {
  sport: BestEffortSport;
  type: string;
  valueKind: BestEffortValueKind;
  higherIsBetter: boolean;
  distance: number | null;
  duration: number | null;
  options: { type: string; valueKind: BestEffortValueKind }[];
  efforts: {
    activityId: string;
    activityName: string | null;
    sport: ActivityType;
    startedAt: string;
    elapsedTime: number;
    value: number;
    overallRank: number;
    year: number;
    yearRank: number;
  }[];
};

export type LiveActivity = {
  id: string;
  sport: ActivityType;
  startedAt: string;
  status: "recording" | "paused" | "ended" | "discarded";
  canShare: boolean;
  elapsedSeconds: number;
  distanceMeters: number;
  lastSequence: number;
  lastPointAt: string | null;
  lastReceivedAt: string | null;
  route: [number, number][];
  athlete?: LiveActivityDtoOutput["athlete"];
  strength?: LiveActivityDtoOutput["strength"];
};
