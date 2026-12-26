import type {
  ActivityDetailDtoOutput,
  ActivityDtoOutput,
  ActivityImageDtoOutput,
  ActivityListResponseDtoOutput,
  ActivityType_Output,
  BestEffortListResponseDtoOutput,
  BestEffortValueKind_Output,
  LiveActivityDtoOutput,
} from "@kondis/sdk/effect";

export type ActivityType = ActivityType_Output;
export type ActivityImage = Omit<ActivityImageDtoOutput, "kind"> & {
  kind: `${ActivityImageDtoOutput["kind"]}`;
};
export type BestEffortValueKind = `${BestEffortValueKind_Output}`;
export type BestEffortHistory = BestEffortListResponseDtoOutput;

/** Longitude and latitude. The API description only says that it is a list of numbers. */
type Position = [number, number];
type RoutePoint = { time: number; coordinate: Position };

type ListedActivity = ActivityListResponseDtoOutput["activities"][number];

/** An activity as the feed lists it. Realtime events leave out its achievements. */
export type Activity = ActivityDtoOutput & {
  track: { type: "LineString"; coordinates: Position[] } | null;
  images: ActivityImage[];
} & Partial<Pick<ListedActivity, "topBestEfforts" | "achievementCount">>;

export type ActivityPage = Omit<ActivityListResponseDtoOutput, "activities"> & {
  activities: Activity[];
};

type Analysis = NonNullable<ActivityDetailDtoOutput["analysis"]>;

export type ActivityDetail = Activity &
  Pick<ActivityDetailDtoOutput, "matchedRouteCount" | "bestEfforts"> & {
    analysis: (Omit<Analysis, "route"> & { route: RoutePoint[] }) | null;
    /** Timed route for a heatmap when there is no analysis to carry it. */
    heatmapRoute: RoutePoint[] | null;
  };

export type LiveActivity = Omit<LiveActivityDtoOutput, "status" | "route"> & {
  status: `${LiveActivityDtoOutput["status"]}`;
  route: Position[];
};
