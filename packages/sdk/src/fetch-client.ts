/**
 * Kondis API
 * 0.0.0
 * DO NOT MODIFY - This file has been generated using oazapfts.
 * See https://www.npmjs.com/package/oazapfts
 */
import * as Oazapfts from '@oazapfts/runtime';
import * as QS from '@oazapfts/runtime/query';
export const defaults: Oazapfts.Defaults<Oazapfts.CustomHeaders> = {
  headers: {},
  baseUrl: '/api/v1',
};
const oazapfts = Oazapfts.runtime(defaults);
export const servers = {
  server1: '/api/v1',
};
export type PingResponseDtoOutput = {
  /** Health status of the API */
  status: string;
};
export type CapabilitiesDtoOutput = {
  /** Upload formats and limits for client-side parsing and UX */
  uploads: {
    /** Accepted activity file extensions */
    activityExtensions: string[];
    /** Accepted activity image file extensions */
    imageExtensions: string[];
    /** Accepted activity video file extensions, also in takeouts */
    videoExtensions: string[];
    limits: {
      /** Maximum accepted activity file size in bytes */
      activityFileBytes: number;
      /** Maximum accepted activity image size in bytes */
      imageFileBytes: number;
      /** Maximum accepted avatar image size in bytes */
      avatarFileBytes: number;
      /** Maximum entry count in an uploaded ZIP archive */
      zipEntries: number;
      /** Maximum expanded size of one ZIP entry in bytes */
      zipEntryBytes: number;
      /** Maximum total expanded size of a ZIP archive in bytes */
      zipExpandedBytes: number;
      /** Maximum accepted ZIP compression ratio */
      zipCompressionRatio: number;
      /** Maximum takeout manifest size in bytes */
      manifestBytes: number;
      /** Maximum takeout manifest row count */
      manifestRows: number;
      /** Maximum size of an uploaded Strava takeout .zip in bytes */
      takeoutArchiveBytes: number;
      /** Size of each chunk of a Strava takeout upload in bytes, except the last */
      takeoutChunkBytes: number;
    };
    /** Videos on activities */
    video: {
      /** Whether the server converts videos, so that they can be added to activities */
      enabled: boolean;
      /** Largest video file accepted, in bytes */
      maxBytes: number;
      /** Size of each chunk of a video upload in bytes, except the last */
      chunkBytes: number;
      /** Longest video that is converted, in seconds */
      maxDurationSeconds: number;
    };
  };
};
export type ActivityUploadResponseDtoOutput = {
  uploadId: string;
  status: ActivityUploadStatus;
  /** Why processing failed, when status is failed */
  error: string | null;
  /** The activity made from this file, or for a duplicate the activity that already had it */
  activityId: string | null;
  externalId: string | null;
  source: string | null;
  /** Uploaded activity file size in bytes */
  byteSize: number;
  /** When the upload was received, in ISO-8601 format */
  createdAt: string;
  /** True when this request queued the file; false when it returned an earlier upload */
  queued: boolean;
};
export type ActivityUploadListDtoOutput = {
  uploads: {
    uploadId: string;
    status: ActivityUploadStatus;
    /** Why processing failed, when status is failed */
    error: string | null;
    /** The activity made from this file, or for a duplicate the activity that already had it */
    activityId: string | null;
    externalId: string | null;
    source: string | null;
    /** Uploaded activity file size in bytes */
    byteSize: number;
    /** When the upload was received, in ISO-8601 format */
    createdAt: string;
  }[];
};
export type ActivityUploadDtoOutput = {
  uploadId: string;
  status: ActivityUploadStatus;
  /** Why processing failed, when status is failed */
  error: string | null;
  /** The activity made from this file, or for a duplicate the activity that already had it */
  activityId: string | null;
  externalId: string | null;
  source: string | null;
  /** Uploaded activity file size in bytes */
  byteSize: number;
  /** When the upload was received, in ISO-8601 format */
  createdAt: string;
};
export type TakeoutArchiveCreateDto = {
  /** File name of the takeout .zip */
  name: string;
  /** Size of the takeout .zip in bytes */
  size: number;
};
export type TakeoutImportStatusDtoOutput = {
  importId: string;
  /** receiving: the client is sending the archive; scanning: the server checks it; uploading: activities are being unpacked; processing: unpacked activities are being imported */
  status: Status;
  /** Null for imports that did not upload an archive */
  archive: {
    /** File name of the uploaded .zip */
    name: string;
    /** Size of the .zip in bytes */
    size: number;
    /** Bytes received so far: the offset of the next chunk */
    received: number;
    /** Size of every chunk but the last, in bytes */
    chunkSize: number;
  } | null;
  /** Activities found in the archive; null until scanned */
  total: number | null;
  /** Activities unpacked so far */
  uploaded: number;
  /** Activities imported, found to be duplicates, or failed */
  processed: number;
  failed: number;
  duplicates: number;
  error: string | null;
  /** Up to 50 failed items, most recent first */
  failures: {
    itemKey: string;
    name: string | null;
    error: string | null;
  }[];
  createdAt: string;
  updatedAt: string;
};
export type TakeoutImportListDtoOutput = {
  imports: {
    importId: string;
    /** receiving: the client is sending the archive; scanning: the server checks it; uploading: activities are being unpacked; processing: unpacked activities are being imported */
    status: Status;
    /** Null for imports that did not upload an archive */
    archive: {
      /** File name of the uploaded .zip */
      name: string;
      /** Size of the .zip in bytes */
      size: number;
      /** Bytes received so far: the offset of the next chunk */
      received: number;
      /** Size of every chunk but the last, in bytes */
      chunkSize: number;
    } | null;
    /** Activities found in the archive; null until scanned */
    total: number | null;
    /** Activities unpacked so far */
    uploaded: number;
    /** Activities imported, found to be duplicates, or failed */
    processed: number;
    failed: number;
    duplicates: number;
    error: string | null;
    /** Up to 50 failed items, most recent first */
    failures: {
      itemKey: string;
      name: string | null;
      error: string | null;
    }[];
    createdAt: string;
    updatedAt: string;
  }[];
};
export type JobCountsDtoOutput = {
  /** Jobs currently executing */
  active: number;
  /** Jobs waiting, including ones deferred to a future time */
  queued: number;
  /** Jobs scheduled to start later and not yet runnable */
  deferred: number;
  /** Jobs runnable right now: the true backlog */
  ready: number;
  /** Recent failures, including the dead letter backlog */
  failed: number;
  /** All retained jobs, including completed ones */
  total: number;
};
export type QueueStatusDtoOutput = {
  /** True when this worker has stopped consuming the queue */
  paused: boolean;
};
export type AllJobStatusResponseDtoOutput = {
  activityParsing: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
  activityEnrichment: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
  activityRanking: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
  backgroundTask: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
  imageProcessing: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
  storage: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
  videoProcessing: {
    jobCounts: JobCountsDtoOutput;
    queueStatus: QueueStatusDtoOutput;
  };
};
export type JobCreateDto = {
  /** The job to run */
  name: Name;
};
export type JobHistoryResponseDtoOutput = {
  jobs: {
    id: string;
    name: string;
    activityId: string | null;
    queue: QueueName_Output;
    status: Status2;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
    attempt: number;
    error: string | null;
  }[];
  total: number;
};
export type QueueCommandDto = {
  /** Operation to perform on the queue */
  command: Command;
};
export type QueueStatusReportDtoOutput = {
  jobCounts: JobCountsDtoOutput;
  queueStatus: QueueStatusDtoOutput;
};
export type LiveActivityListDtoOutput = {
  id: string;
  sport: ActivityType_Output;
  startedAt: string;
  status: Status3;
  canShare: boolean;
  elapsedSeconds: number;
  distanceMeters: number;
  lastSequence: number;
  lastPointAt: string | null;
  lastReceivedAt: string | null;
  /** When the server wrote this answer, by the clock that lastReceivedAt is from */
  answeredAt: string;
  route: number[][];
  /** Who is training. Null on share links */
  athlete: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  } | null;
  /** Progress of a strength workout; null for GPS activities */
  strength: {
    workoutId: string;
    workoutName: string;
    pausedSeconds: number;
    pausedAt: string | null;
    lastSet: {
      exerciseName: string;
      weightKg: number | null;
      enteredUnit: EnteredUnit;
      reps: number | null;
      kind: StrengthSetKind;
    } | null;
    setsDone: number;
    setsPlanned: number;
    volumeKg: number;
    exercises: {
      exerciseId: string;
      exerciseName: string;
      marks: Marks[];
    }[];
    /** Each lift with a completed set, in the order of the workout */
    lifts?: {
      exerciseId: string;
      exerciseName: string;
      equipment: Equipment;
      /** The bar the lifter loads for a barbell lift, else null */
      barKg: number | null;
      /** Completed sets apart from warm-ups and failed sets, in the order of the workout. A lift with only warm-ups or failed sets so far gives all of them */
      sets: {
        weightKg: number | null;
        reps: number;
      }[];
    }[];
    /** The unit every weighted set was entered in; left out when they differ or no set had a weight */
    weightUnit?: WeightUnit;
    records: {
      exerciseId?: string;
      exerciseName: string;
      kind: Kind;
      value: number;
      /** The record it beat, or null the first time an exercise is done */
      previousValue?: number | null;
      weightKg?: number;
      reps?: number;
    }[];
  } | null;
}[];
export type LiveActivityCreateDto = {
  clientSessionId: string;
  sport: ActivityType;
  startedAt: string;
};
export type LiveActivityDtoOutput = {
  id: string;
  sport: ActivityType_Output;
  startedAt: string;
  status: Status3;
  canShare: boolean;
  elapsedSeconds: number;
  distanceMeters: number;
  lastSequence: number;
  lastPointAt: string | null;
  lastReceivedAt: string | null;
  /** When the server wrote this answer, by the clock that lastReceivedAt is from */
  answeredAt: string;
  route: number[][];
  /** Who is training. Null on share links */
  athlete: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  } | null;
  /** Progress of a strength workout; null for GPS activities */
  strength: {
    workoutId: string;
    workoutName: string;
    pausedSeconds: number;
    pausedAt: string | null;
    lastSet: {
      exerciseName: string;
      weightKg: number | null;
      enteredUnit: EnteredUnit;
      reps: number | null;
      kind: StrengthSetKind;
    } | null;
    setsDone: number;
    setsPlanned: number;
    volumeKg: number;
    exercises: {
      exerciseId: string;
      exerciseName: string;
      marks: Marks[];
    }[];
    /** Each lift with a completed set, in the order of the workout */
    lifts?: {
      exerciseId: string;
      exerciseName: string;
      equipment: Equipment;
      /** The bar the lifter loads for a barbell lift, else null */
      barKg: number | null;
      /** Completed sets apart from warm-ups and failed sets, in the order of the workout. A lift with only warm-ups or failed sets so far gives all of them */
      sets: {
        weightKg: number | null;
        reps: number;
      }[];
    }[];
    /** The unit every weighted set was entered in; left out when they differ or no set had a weight */
    weightUnit?: WeightUnit;
    records: {
      exerciseId?: string;
      exerciseName: string;
      kind: Kind;
      value: number;
      /** The record it beat, or null the first time an exercise is done */
      previousValue?: number | null;
      weightKg?: number;
      reps?: number;
    }[];
  } | null;
};
export type LiveActivityStateDto = {
  status: Status4;
  elapsedSeconds: number;
  distanceMeters: number;
};
export type LiveActivityPointsDto = {
  points: {
    sequence: number;
    recordedAt: string;
    latitude: number;
    longitude: number;
    altitude?: number | null;
    accuracyMeters: number;
  }[];
  elapsedSeconds: number;
  distanceMeters: number;
};
export type LiveActivityAckDtoOutput = {
  id: string;
  lastSequence: number;
};
export type LiveActivityShareDtoOutput = {
  token: string;
  expiresAt: string;
};
export type ActivityMetricDtoOutput = {
  /** Elapsed duration in seconds */
  elapsedTime: number;
  /** Moving duration in seconds */
  movingTime: number | null;
  /** Distance in meters */
  distance: number | null;
  /** Total elevation gain in meters */
  elevationGain: number | null;
  /** Total elevation loss in meters */
  elevationLoss: number | null;
  /** Average speed in meters per second */
  avgSpeed: number | null;
  /** Peak speed in meters per second */
  maxSpeed: number | null;
  /** Average heart rate in bpm */
  avgHr: number | null;
  /** Maximum heart rate in bpm */
  maxHr: number | null;
  /** Average cadence in rpm */
  avgCadence: number | null;
  /** Maximum cadence in rpm */
  maxCadence: number | null;
  /** Average power in watts */
  avgPower: number | null;
  /** Maximum power in watts */
  maxPower: number | null;
  /** Normalized power in watts */
  normalizedPower: number | null;
  /** Calories in kcal */
  calories: number | null;
};
export type ActivityListResponseDtoOutput = {
  activities: {
    /** Activity id */
    id: string;
    /** Original uploaded activity filename */
    uploadFileName?: string;
    /** Activity owner id */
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
    sport: ActivityType_Output;
    /** Activity name */
    name: string | null;
    /** Activity description */
    description: string | null;
    /** Exclude from rankings */
    excludeFromRankings: boolean;
    /** Map type, or null to use the sport's default */
    mapType: ActivityMapType | null;
    /** Activity tags */
    tags: ActivityTag_Output[];
    /** Start time in ISO-8601 format */
    startedAt: string;
    /** Minutes east of UTC */
    timezoneOffsetMinutes: number | null;
    /** Where the activity took place: the first GPS fix of a recording, or where a strength workout was done */
    location: {
      /** Latitude in degrees (WGS 84) */
      latitude: number;
      /** Longitude in degrees (WGS 84) */
      longitude: number;
    } | null;
    /** Derived metrics, or null while computation is pending */
    metrics: ActivityMetricDtoOutput | null;
    strength?: {
      durationSeconds: number;
      exerciseCount: number;
      /** Every set checked off, warm-ups and failed sets included */
      setCount: number;
      /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
      workingSets: number;
      /** Reps over every set checked off, warm-ups and failed sets included */
      reps: number;
      /** Weight times reps over every set checked off, warm-ups and failed sets included */
      volumeKg: number;
      recordCount: number;
      topSets: {
        exerciseId: string;
        exerciseName: string;
        weightKg: number;
        reps: number;
      }[];
      workoutId: string;
      /** Records the workout beat. The first time an exercise is done sets none */
      records: {
        exerciseId: string;
        exerciseName: string;
        kind: Kind;
        value: number;
        previousValue: number;
        weightKg: number;
        reps: number;
      }[];
      /** Each lift in the workout, in the order it was first done */
      exercises: {
        exerciseId: string;
        exerciseName: string;
        equipment: Equipment;
        /** The bar the lifter loads for a barbell lift, else null */
        barKg: number | null;
        /** Completed sets apart from warm-ups and failed sets, in the order they were done. A lift with only warm-ups or failed sets gives all of them */
        sets: {
          weightKg: number | null;
          reps: number;
        }[];
        /** Rank of the workout's heaviest set among the lifter's workouts with this lift that year, if in the top three */
        yearRank: number | null;
      }[];
      /** Calendar year of the workout in its own time zone */
      year: number;
      /** The unit every weighted set was entered in; left out when they differ or no set had a weight */
      weightUnit?: WeightUnit;
    };
    /** Creation timestamp in ISO-8601 format */
    createdAt: string;
    /** Last update timestamp in ISO-8601 format */
    updatedAt: string;
    topBestEfforts:
      | {
          type: BestEffortType_Output;
          /** Best-effort value; watts for power efforts */
          value: number;
          overallRank: number;
          yearRank: number;
        }[]
      | null;
    achievementCount: number | null;
    /** Simplified GPS route as GeoJSON */
    track: {
      type: Type;
      coordinates: number[][];
    } | null;
    images: {
      id: string;
      /** A photo or a video. Servers before videos leave it out: a photo. */
      kind: Kind2;
      caption: string | null;
      sortOrder: number;
      width: number | null;
      height: number | null;
      /** A video's length in milliseconds */
      durationMs: number | null;
      status: Status5;
      /** How much of a video is converted, from 0 to 1, while its status is processing */
      progress: number | null;
      /** Why a video could not be converted */
      error: string | null;
      thumbnail: string | null;
      preview: string | null;
      /** The file as it was uploaded. Null for an API key or OAuth token without the location:read scope */
      original: string | null;
      /** An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges */
      video: string | null;
    }[];
  }[];
  /** Cursor for the next page, or null at the end */
  nextCursor: string | null;
  /** Total number of activities */
  total: number;
};
export type DirectActivityCreateDto = {
  sport: ActivityType;
  name: string | null;
  description: string | null;
  tags: ActivityTag[];
  startedAt: string;
  timezoneOffsetMinutes: number | null;
  metrics: ActivityMetricDtoOutput;
  streams: {
    type: Type2;
    data: number[];
  }[];
  laps: {
    lapIndex: number;
    startedAt: string | null;
    elapsedTime: number | null;
    movingTime: number | null;
    distance: number | null;
    avgHr: number | null;
    maxHr: number | null;
    avgPower: number | null;
    avgSpeedMps: number | null;
  }[];
};
export type ActivityDtoOutput = {
  /** Activity id */
  id: string;
  /** Original uploaded activity filename */
  uploadFileName?: string;
  /** Activity owner id */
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
  sport: ActivityType_Output;
  /** Activity name */
  name: string | null;
  /** Activity description */
  description: string | null;
  /** Exclude from rankings */
  excludeFromRankings: boolean;
  /** Map type, or null to use the sport's default */
  mapType: ActivityMapType | null;
  /** Activity tags */
  tags: ActivityTag_Output[];
  /** Start time in ISO-8601 format */
  startedAt: string;
  /** Minutes east of UTC */
  timezoneOffsetMinutes: number | null;
  /** Where the activity took place: the first GPS fix of a recording, or where a strength workout was done */
  location: {
    /** Latitude in degrees (WGS 84) */
    latitude: number;
    /** Longitude in degrees (WGS 84) */
    longitude: number;
  } | null;
  /** Derived metrics, or null while computation is pending */
  metrics: ActivityMetricDtoOutput | null;
  strength?: {
    durationSeconds: number;
    exerciseCount: number;
    /** Every set checked off, warm-ups and failed sets included */
    setCount: number;
    /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
    workingSets: number;
    /** Reps over every set checked off, warm-ups and failed sets included */
    reps: number;
    /** Weight times reps over every set checked off, warm-ups and failed sets included */
    volumeKg: number;
    recordCount: number;
    topSets: {
      exerciseId: string;
      exerciseName: string;
      weightKg: number;
      reps: number;
    }[];
    workoutId: string;
    /** Records the workout beat. The first time an exercise is done sets none */
    records: {
      exerciseId: string;
      exerciseName: string;
      kind: Kind3;
      value: number;
      previousValue: number;
      weightKg: number;
      reps: number;
    }[];
    /** Each lift in the workout, in the order it was first done */
    exercises: {
      exerciseId: string;
      exerciseName: string;
      equipment: Equipment;
      /** The bar the lifter loads for a barbell lift, else null */
      barKg: number | null;
      /** Completed sets apart from warm-ups and failed sets, in the order they were done. A lift with only warm-ups or failed sets gives all of them */
      sets: {
        weightKg: number | null;
        reps: number;
      }[];
      /** Rank of the workout's heaviest set among the lifter's workouts with this lift that year, if in the top three */
      yearRank: number | null;
    }[];
    /** Calendar year of the workout in its own time zone */
    year: number;
    /** The unit every weighted set was entered in; left out when they differ or no set had a weight */
    weightUnit?: WeightUnit;
  };
  /** Creation timestamp in ISO-8601 format */
  createdAt: string;
  /** Last update timestamp in ISO-8601 format */
  updatedAt: string;
};
export type ActivityTypeSettingsOutput = {
  type: ActivityType_Output;
  averageMetric: AverageMetric;
  showAveragePower: boolean;
  bestEffortGroup: BestEffortGroup;
  mapType: ActivityMapType;
};
export type ActivityTypeListResponseDtoOutput = ActivityTypeSettingsOutput[];
export type ActivityTagListResponseDtoOutput = {
  tag: ActivityTag_Output;
  label: string;
  sports: 'all' | ActivityType_Output[];
}[];
export type BestEffortRecordListResponseDtoOutput = {
  /** The best effort of each type the user has one of, running first */
  efforts: {
    sport: BestEffortSport_Output;
    type: BestEffortType_Output;
    valueKind: BestEffortValueKind_Output;
    /** Seconds, meters or watts, depending on the value kind */
    value: number;
    activityId: string;
    startedAt: string;
  }[];
};
export type BestEffortListResponseDtoOutput = {
  sport: BestEffortSport_Output;
  type: BestEffortType_Output;
  valueKind: BestEffortValueKind_Output;
  higherIsBetter: boolean;
  /** Selected distance in meters, when applicable */
  distance: number | null;
  /** Selected duration in seconds, when applicable */
  duration: number | null;
  options: {
    type: BestEffortType_Output;
    valueKind: BestEffortValueKind_Output;
  }[];
  efforts: {
    activityId: string;
    activityName: string | null;
    sport: ActivityType_Output;
    startedAt: string;
    elapsedTime: number;
    value: number;
    overallRank: number;
    year: number;
    yearRank: number;
  }[];
};
export type ActivityDetailDtoOutput = {
  /** Activity id */
  id: string;
  /** Original uploaded activity filename */
  uploadFileName?: string;
  /** Activity owner id */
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
  sport: ActivityType_Output;
  /** Activity name */
  name: string | null;
  /** Activity description */
  description: string | null;
  /** Exclude from rankings */
  excludeFromRankings: boolean;
  /** Map type, or null to use the sport's default */
  mapType: ActivityMapType | null;
  /** Activity tags */
  tags: ActivityTag_Output[];
  /** Start time in ISO-8601 format */
  startedAt: string;
  /** Minutes east of UTC */
  timezoneOffsetMinutes: number | null;
  /** Where the activity took place: the first GPS fix of a recording, or where a strength workout was done */
  location: {
    /** Latitude in degrees (WGS 84) */
    latitude: number;
    /** Longitude in degrees (WGS 84) */
    longitude: number;
  } | null;
  /** Derived metrics, or null while computation is pending */
  metrics: ActivityMetricDtoOutput | null;
  strength?: {
    durationSeconds: number;
    exerciseCount: number;
    /** Every set checked off, warm-ups and failed sets included */
    setCount: number;
    /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
    workingSets: number;
    /** Reps over every set checked off, warm-ups and failed sets included */
    reps: number;
    /** Weight times reps over every set checked off, warm-ups and failed sets included */
    volumeKg: number;
    recordCount: number;
    topSets: {
      exerciseId: string;
      exerciseName: string;
      weightKg: number;
      reps: number;
    }[];
    workoutId: string;
    /** Records the workout beat. The first time an exercise is done sets none */
    records: {
      exerciseId: string;
      exerciseName: string;
      kind: Kind3;
      value: number;
      previousValue: number;
      weightKg: number;
      reps: number;
    }[];
    /** Each lift in the workout, in the order it was first done */
    exercises: {
      exerciseId: string;
      exerciseName: string;
      equipment: Equipment;
      /** The bar the lifter loads for a barbell lift, else null */
      barKg: number | null;
      /** Completed sets apart from warm-ups and failed sets, in the order they were done. A lift with only warm-ups or failed sets gives all of them */
      sets: {
        weightKg: number | null;
        reps: number;
      }[];
      /** Rank of the workout's heaviest set among the lifter's workouts with this lift that year, if in the top three */
      yearRank: number | null;
    }[];
    /** Calendar year of the workout in its own time zone */
    year: number;
    /** The unit every weighted set was entered in; left out when they differ or no set had a weight */
    weightUnit?: WeightUnit;
  };
  /** Creation timestamp in ISO-8601 format */
  createdAt: string;
  /** Last update timestamp in ISO-8601 format */
  updatedAt: string;
  images: {
    id: string;
    /** A photo or a video. Servers before videos leave it out: a photo. */
    kind: Kind4;
    caption: string | null;
    sortOrder: number;
    width: number | null;
    height: number | null;
    /** A video's length in milliseconds */
    durationMs: number | null;
    status: Status5;
    /** How much of a video is converted, from 0 to 1, while its status is processing */
    progress: number | null;
    /** Why a video could not be converted */
    error: string | null;
    thumbnail: string | null;
    preview: string | null;
    /** The file as it was uploaded. Null for an API key or OAuth token without the location:read scope */
    original: string | null;
    /** An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges */
    video: string | null;
  }[];
  /** GPS route as GeoJSON */
  track: {
    type: Type3;
    coordinates: number[][];
  } | null;
  /** Split, profile, and route data for activity analysis */
  analysis: {
    /** Consecutive kilometre splits */
    splits: {
      /** Split distance in meters */
      distance: number;
      /** Split duration in seconds */
      elapsedTime: number;
      /** Start offset from activity start in seconds */
      startTime: number;
      /** End offset from activity start in seconds */
      endTime: number;
      /** Average heart rate during the split */
      avgHr: number | null;
      /** Net elevation change during the split in meters */
      elevationChange: number | null;
    }[];
    /** Downsampled elevation profile points */
    profile: {
      distance: number;
      time: number;
      altitude: number;
      heartRate: number | null;
    }[];
    /** Downsampled route points aligned to elapsed time */
    route: {
      time: number;
      coordinate: number[];
    }[];
  } | null;
  /** Route points aligned to elapsed time for a heatmap, when analysis does not already carry them */
  heatmapRoute:
    | {
        time: number;
        coordinate: number[];
      }[]
    | null;
  bestEfforts:
    | {
        type: BestEffortType_Output;
        /** Best-effort value; watts for power efforts */
        value: number;
        /** Standard effort distance in meters */
        distance: number;
        /** Effort duration in seconds */
        elapsedTime: number;
        /** Start offset from activity start in seconds */
        startTime: number;
        /** End offset from activity start in seconds */
        endTime: number;
        /** Average heart rate during the effort */
        avgHr: number | null;
        /** Net elevation change during the effort in meters */
        elevationChange: number | null;
        /** Rank among all matching efforts */
        overallRank: number;
        /** Local calendar year of the activity */
        year: number;
        /** Rank among matching efforts in that calendar year */
        yearRank: number;
      }[]
    | null;
  /** Activities matched to the same GPS route, or null while matching is pending */
  matchedRouteCount: number | null;
};
export type ActivityUpdateDto = {
  /** Display name for the activity */
  name?: string | null;
  /** Description for the activity */
  description?: string | null;
  /** Exclude from rankings */
  excludeFromRankings?: boolean;
  /** Map type, or null to use the sport's default */
  mapType?: ActivityMapType | null;
  /** Replace the activity tags */
  tags?: ActivityTag[];
  sport?: ActivityType;
  /** Updated start time in ISO-8601 format */
  startedAt?: string;
};
export type MatchedRouteListResponseDtoOutput = {
  sourceActivityId: string;
  activities:
    | {
        /** Activity id */
        id: string;
        /** Original uploaded activity filename */
        uploadFileName?: string;
        /** Activity owner id */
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
        sport: ActivityType_Output;
        /** Activity name */
        name: string | null;
        /** Activity description */
        description: string | null;
        /** Exclude from rankings */
        excludeFromRankings: boolean;
        /** Map type, or null to use the sport's default */
        mapType: ActivityMapType | null;
        /** Activity tags */
        tags: ActivityTag_Output[];
        /** Start time in ISO-8601 format */
        startedAt: string;
        /** Minutes east of UTC */
        timezoneOffsetMinutes: number | null;
        /** Where the activity took place: the first GPS fix of a recording, or where a strength workout was done */
        location: {
          /** Latitude in degrees (WGS 84) */
          latitude: number;
          /** Longitude in degrees (WGS 84) */
          longitude: number;
        } | null;
        /** Derived metrics, or null while computation is pending */
        metrics: ActivityMetricDtoOutput | null;
        strength?: {
          durationSeconds: number;
          exerciseCount: number;
          /** Every set checked off, warm-ups and failed sets included */
          setCount: number;
          /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
          workingSets: number;
          /** Reps over every set checked off, warm-ups and failed sets included */
          reps: number;
          /** Weight times reps over every set checked off, warm-ups and failed sets included */
          volumeKg: number;
          recordCount: number;
          topSets: {
            exerciseId: string;
            exerciseName: string;
            weightKg: number;
            reps: number;
          }[];
          workoutId: string;
          /** Records the workout beat. The first time an exercise is done sets none */
          records: {
            exerciseId: string;
            exerciseName: string;
            kind: Kind5;
            value: number;
            previousValue: number;
            weightKg: number;
            reps: number;
          }[];
          /** Each lift in the workout, in the order it was first done */
          exercises: {
            exerciseId: string;
            exerciseName: string;
            equipment: Equipment;
            /** The bar the lifter loads for a barbell lift, else null */
            barKg: number | null;
            /** Completed sets apart from warm-ups and failed sets, in the order they were done. A lift with only warm-ups or failed sets gives all of them */
            sets: {
              weightKg: number | null;
              reps: number;
            }[];
            /** Rank of the workout's heaviest set among the lifter's workouts with this lift that year, if in the top three */
            yearRank: number | null;
          }[];
          /** Calendar year of the workout in its own time zone */
          year: number;
          /** The unit every weighted set was entered in; left out when they differ or no set had a weight */
          weightUnit?: WeightUnit;
        };
        /** Creation timestamp in ISO-8601 format */
        createdAt: string;
        /** Last update timestamp in ISO-8601 format */
        updatedAt: string;
      }[]
    | null;
};
export type ActivityImageListDtoOutput = {
  id: string;
  /** A photo or a video. Servers before videos leave it out: a photo. */
  kind: Kind6;
  caption: string | null;
  sortOrder: number;
  width: number | null;
  height: number | null;
  /** A video's length in milliseconds */
  durationMs: number | null;
  status: Status5;
  /** How much of a video is converted, from 0 to 1, while its status is processing */
  progress: number | null;
  /** Why a video could not be converted */
  error: string | null;
  thumbnail: string | null;
  preview: string | null;
  /** The file as it was uploaded. Null for an API key or OAuth token without the location:read scope */
  original: string | null;
  /** An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges */
  video: string | null;
}[];
export type ActivityImageDtoOutput = {
  id: string;
  /** A photo or a video. Servers before videos leave it out: a photo. */
  kind: Kind6;
  caption: string | null;
  sortOrder: number;
  width: number | null;
  height: number | null;
  /** A video's length in milliseconds */
  durationMs: number | null;
  status: Status5;
  /** How much of a video is converted, from 0 to 1, while its status is processing */
  progress: number | null;
  /** Why a video could not be converted */
  error: string | null;
  thumbnail: string | null;
  preview: string | null;
  /** The file as it was uploaded. Null for an API key or OAuth token without the location:read scope */
  original: string | null;
  /** An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges */
  video: string | null;
};
export type ActivityImageUpdateDto = {
  caption?: string | null;
  sortOrder?: number;
};
export type ActivityVideoCreateDto = {
  /** The name of the video file, with its extension */
  filename: string;
  /** The size of the video file in bytes */
  size: number;
  caption?: string | null;
};
export type ActivityVideoUploadDtoOutput = {
  video: {
    id: string;
    /** A photo or a video. Servers before videos leave it out: a photo. */
    kind: Kind6;
    caption: string | null;
    sortOrder: number;
    width: number | null;
    height: number | null;
    /** A video's length in milliseconds */
    durationMs: number | null;
    status: Status5;
    /** How much of a video is converted, from 0 to 1, while its status is processing */
    progress: number | null;
    /** Why a video could not be converted */
    error: string | null;
    thumbnail: string | null;
    preview: string | null;
    /** The file as it was uploaded. Null for an API key or OAuth token without the location:read scope */
    original: string | null;
    /** An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges */
    video: string | null;
  };
  upload: {
    size: number;
    /** Bytes stored so far: send the next chunk from here */
    received: number;
    /** The size of every chunk but the last */
    chunkSize: number;
  };
};
export type ActivityUnfinishedVideoListDtoOutput = {
  video: {
    id: string;
    /** A photo or a video. Servers before videos leave it out: a photo. */
    kind: Kind6;
    caption: string | null;
    sortOrder: number;
    width: number | null;
    height: number | null;
    /** A video's length in milliseconds */
    durationMs: number | null;
    status: Status5;
    /** How much of a video is converted, from 0 to 1, while its status is processing */
    progress: number | null;
    /** Why a video could not be converted */
    error: string | null;
    thumbnail: string | null;
    preview: string | null;
    /** The file as it was uploaded. Null for an API key or OAuth token without the location:read scope */
    original: string | null;
    /** An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges */
    video: string | null;
  };
  upload: {
    size: number;
    /** Bytes stored so far: send the next chunk from here */
    received: number;
    /** The size of every chunk but the last */
    chunkSize: number;
  };
  /** The name of the video file, as it was uploaded */
  filename: string;
}[];
export type AuthCapabilitiesDtoOutput = {
  direct: true;
};
export type SetupStatusDtoOutput = {
  setupRequired: boolean;
  registrationEnabled: boolean;
};
export type SetupCredentialsDto = {
  email: string;
  firstName?: string;
  lastName?: string;
  password: string;
  setupTicket: string;
};
export type AuthSessionDtoOutput = {
  accessToken: string;
  setup: boolean;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: Role;
    avatarUrl: string | null;
    /** Metric or imperial, for every device */
    unitSystem: UnitSystem;
  };
};
export type SetupTokenCredentialsDto = {
  setupToken: string;
};
export type SetupTicketDtoOutput = {
  token: string;
  expiresAt: string;
};
export type SetupTicketCredentialsDto = {
  setupTicket: string;
};
export type SetupValidationDtoOutput = {
  valid: true;
};
export type CredentialsDto = {
  email: string;
  firstName?: string;
  lastName?: string;
  password: string;
};
export type RegistrationCredentialsDto = {
  email: string;
  firstName: string;
  lastName: string;
  password: string;
};
export type AuthUserDtoOutput = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  avatarUrl: string | null;
  /** Metric or imperial, for every device */
  unitSystem: UnitSystem;
};
export type ActivityEventsTicketDtoOutput = {
  token: string;
  expiresAt: string;
};
export type UserCreateDto = {
  email: string;
  firstName: string;
  lastName: string;
  password: string;
  role?: Role2;
};
export type UserUpdateDto = {
  firstName?: string;
  lastName?: string;
  /** Metric or imperial for the whole account, on every device */
  unitSystem?: UnitSystem;
};
export type PeopleListDtoOutput = {
  user: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
  relation: {
    following: boolean;
    incomingRequest: boolean;
    outgoingRequest: boolean;
    blockedByViewer: boolean;
    blockedViewer: boolean;
  };
}[];
export type PersonDtoOutput = {
  user: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
  relation: {
    following: boolean;
    incomingRequest: boolean;
    outgoingRequest: boolean;
    blockedByViewer: boolean;
    blockedViewer: boolean;
  };
};
export type RequestListDtoOutput = {
  id: string;
  createdAt: string;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
}[];
export type LikeStateDtoOutput = {
  liked: boolean;
  likeCount: number;
};
export type LikerListDtoOutput = {
  id: string;
  firstName: string;
  lastName: string;
  avatarUrl: string | null;
}[];
export type NotificationListDtoOutput = {
  notifications: {
    id: string;
    type: Type4;
    createdAt: string;
    actor: {
      id: string;
      firstName: string;
      lastName: string;
      avatarUrl: string | null;
    };
    activityId: string | null;
    activityName: string | null;
    readAt: string | null;
  }[];
  unreadCount: number;
};
export type NotificationsReadDtoOutput = {
  markedRead: boolean;
};
export type CommentListDtoOutput = {
  comments: {
    id: string;
    body: string;
    createdAt: string;
    updatedAt: string;
    user: {
      id: string;
      firstName: string;
      lastName: string;
      avatarUrl: string | null;
    };
  }[];
  nextCursor: string | null;
};
export type CommentCreateDto = {
  body: string;
};
export type CommentDtoOutput = {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
};
export type CommentUpdateDto = {
  body: string;
};
export type ActivityTotalsDtoOutput = {
  /** Totals per local month and sport, newest month first */
  months: {
    /** Local calendar month, YYYY-MM */
    month: string;
    sport: ActivityType_Output;
    count: number;
    /** Distance in meters */
    distance: number;
    /** Moving time in seconds, or elapsed time when unknown */
    movingTime: number;
    /** Strength volume in kilograms */
    volumeKg: number;
  }[];
};
export type ProfileRecordsDtoOutput = {
  /** Fastest 5 km */
  run5k: {
    activityId: string;
    activityName: string | null;
    startedAt: string;
    /** Seconds for a time, meters for a distance */
    value: number;
  } | null;
  /** Longest ride */
  longestRide: {
    activityId: string;
    activityName: string | null;
    startedAt: string;
    /** Seconds for a time, meters for a distance */
    value: number;
  } | null;
  /** The lifts with the highest estimated one-rep max, best first */
  lifts: {
    exercise: {
      id: string;
      /** Stable key of a built-in exercise; null for your own */
      key: string | null;
      name: string;
      equipment: Equipment;
      measure: Measure;
      category: Category;
      unilateral: boolean;
      custom: boolean;
      archived: boolean;
      /** How many of your finished workouts include it */
      useCount: number;
      preference: {
        restSeconds: number | null;
        incrementKg: number | null;
        barKg: number | null;
        effort: Effort;
        warmupScheme:
          | {
              percent: number;
              reps: number;
            }[]
          | null;
        stickyNote: string | null;
      } | null;
    };
    /** Best estimated one-rep max and the set it came from */
    e1rm: {
      value: number;
      weightKg: number;
      reps: number;
      workoutId: string;
      achievedAt: string;
    } | null;
    /** Heaviest weight lifted, with the most reps done at it and when */
    heaviest: {
      value: number;
      weightKg: number;
      reps: number;
      workoutId: string;
      achievedAt: string;
    } | null;
    /** Start of the latest finished workout with the lift */
    lastTrainedAt: string | null;
  }[];
};
export type StrengthPreferencesDtoOutput = {
  defaultRestSeconds: number;
  /** Show the rest timer. Off by default */
  restTimer: boolean;
  /** Start the rest timer when a working set is marked done */
  autoStartRest: boolean;
  barKg: number;
  collarKg: number;
  /** The active kilo gym, for clients that know no gyms */
  plates: {
    weightKg: number;
    count: number;
  }[];
  /** At least one gym in each unit, one of them active */
  gyms: {
    id: string;
    /** Null shows the app's own name for the unit */
    name: string | null;
    unit: Unit;
    /** The gym the calculator loads sets in this unit from; one per unit */
    active: boolean;
    bars: number[];
    /** The bar the calculator starts on */
    bar: number;
    plates: {
      /** In the gym's unit */
      weight: number;
      /** How many the gym has in all; null for no limit */
      count: number | null;
      /** A colour the lifter picked; null for the usual colour of the weight */
      color: string | null;
    }[];
    /** One collar */
    collar: number;
    collarOn: boolean;
  }[];
  e1rmFormula: E1rmFormula;
  /** Show workouts in progress to followers */
  shareLive: boolean;
  keepScreenOn: boolean;
};
export type StrengthPreferencesUpdateDto = {
  defaultRestSeconds?: number;
  /** Show the rest timer. Off by default */
  restTimer?: boolean;
  /** Start the rest timer when a working set is marked done */
  autoStartRest?: boolean;
  barKg?: number;
  collarKg?: number;
  /** The active kilo gym, for clients that know no gyms */
  plates?: {
    weightKg: number;
    count: number;
  }[];
  /** At least one gym in each unit, one of them active */
  gyms?: {
    id: string;
    /** Null shows the app's own name for the unit */
    name: string | null;
    unit: Unit;
    /** The gym the calculator loads sets in this unit from; one per unit */
    active: boolean;
    bars: number[];
    /** The bar the calculator starts on */
    bar: number;
    plates: {
      /** In the gym's unit */
      weight: number;
      /** How many the gym has in all; null for no limit */
      count: number | null;
      /** A colour the lifter picked; null for the usual colour of the weight */
      color: string | null;
    }[];
    /** One collar */
    collar: number;
    collarOn: boolean;
  }[];
  e1rmFormula?: E1rmFormula;
  /** Show workouts in progress to followers */
  shareLive?: boolean;
  keepScreenOn?: boolean;
};
export type ExerciseListDtoOutput = {
  id: string;
  /** Stable key of a built-in exercise; null for your own */
  key: string | null;
  name: string;
  equipment: Equipment;
  measure: Measure;
  category: Category;
  unilateral: boolean;
  custom: boolean;
  archived: boolean;
  /** How many of your finished workouts include it */
  useCount: number;
  preference: {
    restSeconds: number | null;
    incrementKg: number | null;
    barKg: number | null;
    effort: Effort;
    warmupScheme:
      | {
          percent: number;
          reps: number;
        }[]
      | null;
    stickyNote: string | null;
  } | null;
}[];
export type ExerciseCreateDto = {
  name: string;
  equipment: Equipment;
  measure: Measure;
  category: Category;
  unilateral?: boolean;
};
export type ExerciseDtoOutput = {
  id: string;
  /** Stable key of a built-in exercise; null for your own */
  key: string | null;
  name: string;
  equipment: Equipment;
  measure: Measure;
  category: Category;
  unilateral: boolean;
  custom: boolean;
  archived: boolean;
  /** How many of your finished workouts include it */
  useCount: number;
  preference: {
    restSeconds: number | null;
    incrementKg: number | null;
    barKg: number | null;
    effort: Effort;
    warmupScheme:
      | {
          percent: number;
          reps: number;
        }[]
      | null;
    stickyNote: string | null;
  } | null;
};
export type StrengthBestsDtoOutput = {
  exercise: {
    id: string;
    /** Stable key of a built-in exercise; null for your own */
    key: string | null;
    name: string;
    equipment: Equipment;
    measure: Measure;
    category: Category;
    unilateral: boolean;
    custom: boolean;
    archived: boolean;
    /** How many of your finished workouts include it */
    useCount: number;
    preference: {
      restSeconds: number | null;
      incrementKg: number | null;
      barKg: number | null;
      effort: Effort;
      warmupScheme:
        | {
            percent: number;
            reps: number;
          }[]
        | null;
      stickyNote: string | null;
    } | null;
  };
  /** Best estimated one-rep max and the set it came from */
  e1rm: {
    value: number;
    weightKg: number;
    reps: number;
    workoutId: string;
    achievedAt: string;
  } | null;
  /** Heaviest weight lifted, with the most reps done at it and when */
  heaviest: {
    value: number;
    weightKg: number;
    reps: number;
    workoutId: string;
    achievedAt: string;
  } | null;
  /** Start of the latest finished workout with the lift */
  lastTrainedAt: string | null;
}[];
export type ExerciseDetailDtoOutput = {
  exercise: {
    id: string;
    /** Stable key of a built-in exercise; null for your own */
    key: string | null;
    name: string;
    equipment: Equipment;
    measure: Measure;
    category: Category;
    unilateral: boolean;
    custom: boolean;
    archived: boolean;
    /** How many of your finished workouts include it */
    useCount: number;
    preference: {
      restSeconds: number | null;
      incrementKg: number | null;
      barKg: number | null;
      effort: Effort;
      warmupScheme:
        | {
            percent: number;
            reps: number;
          }[]
        | null;
      stickyNote: string | null;
    } | null;
  };
  bests: {
    exerciseId: string;
    e1rm: number | null;
    heaviestKg: number | null;
    repsByWeight: {
      weightKg: number;
      reps: number;
    }[];
  };
  records: {
    setId: string;
    exerciseId: string;
    kind: Kind7;
    value: number;
    previousValue: number | null;
    weightKg: number;
    reps: number;
    workoutId: string;
    achievedAt: string;
  }[];
  /** Every finished session, newest first */
  sessions: {
    exerciseId: string;
    workoutId: string;
    startedAt: string;
    sets: {
      kind: StrengthSetKind;
      weightKg: number | null;
      enteredUnit: EnteredUnit;
      reps: number | null;
      durationSeconds: number | null;
      distanceM: number | null;
      rpe: number | null;
      rir: number | null;
      failed: boolean;
    }[];
    workoutName: string;
    activityId: string | null;
    /** Records the session beat. The first time an exercise is done sets none */
    records: Records[];
  }[];
  e1rmSeries: {
    workoutId: string;
    activityId: string | null;
    startedAt: string;
    e1rm: number;
    /** Weight of the set the estimate came from */
    weightKg: number;
    reps: number;
  }[];
  /** Heaviest weight lifted, with the most reps done at it */
  heaviest: {
    weightKg: number;
    reps: number;
    workoutId: string;
    activityId: string | null;
    achievedAt: string;
  } | null;
  /** Best estimated one-rep max and the set it came from */
  bestE1rm: {
    weightKg: number;
    reps: number;
    workoutId: string;
    activityId: string | null;
    achievedAt: string;
    e1rm: number;
  } | null;
  /** Heaviest weight done for each rep count up to 12, fewest reps first */
  repMaxes: {
    weightKg: number;
    reps: number;
    workoutId: string;
    activityId: string | null;
    achievedAt: string;
  }[];
};
export type ExerciseUpdateDto = {
  name?: string;
  equipment?: Equipment;
  measure?: Measure;
  category?: Category;
  unilateral?: boolean;
  archived?: boolean;
};
export type ExerciseContextDtoOutput = {
  exercise: {
    id: string;
    /** Stable key of a built-in exercise; null for your own */
    key: string | null;
    name: string;
    equipment: Equipment;
    measure: Measure;
    category: Category;
    unilateral: boolean;
    custom: boolean;
    archived: boolean;
    /** How many of your finished workouts include it */
    useCount: number;
    preference: {
      restSeconds: number | null;
      incrementKg: number | null;
      barKg: number | null;
      effort: Effort;
      warmupScheme:
        | {
            percent: number;
            reps: number;
          }[]
        | null;
      stickyNote: string | null;
    } | null;
  };
  previous: {
    exerciseId: string;
    workoutId: string;
    startedAt: string;
    sets: {
      kind: StrengthSetKind;
      weightKg: number | null;
      enteredUnit: EnteredUnit;
      reps: number | null;
      durationSeconds: number | null;
      distanceM: number | null;
      rpe: number | null;
      rir: number | null;
      failed: boolean;
    }[];
  } | null;
  bests: {
    exerciseId: string;
    e1rm: number | null;
    heaviestKg: number | null;
    repsByWeight: {
      weightKg: number;
      reps: number;
    }[];
  };
};
export type WorkoutListDtoOutput = {
  workouts: {
    id: string;
    name: string;
    startedAt: string;
    activityId: string | null;
    summary: {
      durationSeconds: number;
      exerciseCount: number;
      /** Every set checked off, warm-ups and failed sets included */
      setCount: number;
      /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
      workingSets: number;
      /** Reps over every set checked off, warm-ups and failed sets included */
      reps: number;
      /** Weight times reps over every set checked off, warm-ups and failed sets included */
      volumeKg: number;
      recordCount: number;
      topSets: {
        exerciseId: string;
        exerciseName: string;
        weightKg: number;
        reps: number;
      }[];
    } | null;
  }[];
  nextCursor: string | null;
};
export type WorkoutCreateDto = {
  /** Chosen by the client so a retried start returns the same workout */
  id: string;
  name?: string;
  startedAt: string;
  timezoneOffsetMinutes?: number | null;
  /** Start from this routine */
  routineId?: string;
  /** Start with the exercises and sets of a past workout */
  repeatWorkoutId?: string;
};
export type WorkoutWithContextDtoOutput = {
  workout: {
    id: string;
    name: string;
    status: Status6;
    startedAt: string;
    endedAt: string | null;
    pausedAt: string | null;
    pausedSeconds: number;
    restStartedAt: string | null;
    /** Clients count the rest timer down to this time */
    restEndsAt: string | null;
    routineId: string | null;
    liveActivityId: string | null;
    activityId: string | null;
    bodyweightKg: number | null;
    feeling: number | null;
    /** Last night's sleep, 1 poor to 5 good */
    sleep: number | null;
    /** Calories over the last day, 1 deficit, 3 balance, 5 surplus */
    calories: number | null;
    /** Stress in life right now, 1 stressful to 5 relaxed */
    stress: number | null;
    notes: string | null;
    timezoneOffsetMinutes: number | null;
    /** Where the workout is done, or null until a client sends it */
    location: {
      /** Latitude in degrees (WGS 84) */
      latitude: number;
      /** Longitude in degrees (WGS 84) */
      longitude: number;
    } | null;
    revision: number;
    summary: {
      durationSeconds: number;
      exerciseCount: number;
      /** Every set checked off, warm-ups and failed sets included */
      setCount: number;
      /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
      workingSets: number;
      /** Reps over every set checked off, warm-ups and failed sets included */
      reps: number;
      /** Weight times reps over every set checked off, warm-ups and failed sets included */
      volumeKg: number;
      recordCount: number;
      topSets: {
        exerciseId: string;
        exerciseName: string;
        weightKg: number;
        reps: number;
      }[];
    } | null;
    blocks: {
      id: string;
      position: number;
      exerciseId: string;
      supersetKey: string | null;
      restSeconds: number | null;
      note: string | null;
      sets: {
        id: string;
        position: number;
        kind: StrengthSetKind;
        weightKg: number | null;
        enteredUnit: EnteredUnit;
        reps: number | null;
        durationSeconds: number | null;
        distanceM: number | null;
        rpe: number | null;
        rir: number | null;
        failed: boolean;
        /** Taken to as many reps as the lifter could do */
        maxReps: boolean;
        note?: string | null;
        /** When the set was checked off; null while open */
        completedAt: string | null;
        targetWeightKg: number | null;
        targetReps: number | null;
        /** The RPE a routine or an earlier session asked for */
        targetRpe: number | null;
      }[];
    }[];
    records: {
      setId: string;
      exerciseId: string;
      kind: Kind7;
      value: number;
      previousValue: number | null;
      weightKg: number;
      reps: number;
    }[];
  };
  context: {
    /** Every exercise the workout uses */
    exercises: {
      id: string;
      /** Stable key of a built-in exercise; null for your own */
      key: string | null;
      name: string;
      equipment: Equipment;
      measure: Measure;
      category: Category;
      unilateral: boolean;
      custom: boolean;
      archived: boolean;
      /** How many of your finished workouts include it */
      useCount: number;
      preference: {
        restSeconds: number | null;
        incrementKg: number | null;
        barKg: number | null;
        effort: Effort;
        warmupScheme:
          | {
              percent: number;
              reps: number;
            }[]
          | null;
        stickyNote: string | null;
      } | null;
    }[];
    /** The last finished session of each exercise */
    previous: {
      exerciseId: string;
      workoutId: string;
      startedAt: string;
      sets: {
        kind: StrengthSetKind;
        weightKg: number | null;
        enteredUnit: EnteredUnit;
        reps: number | null;
        durationSeconds: number | null;
        distanceM: number | null;
        rpe: number | null;
        rir: number | null;
        failed: boolean;
      }[];
    }[];
    /** Bests from earlier workouts, for flagging records as sets are checked */
    bests: {
      exerciseId: string;
      e1rm: number | null;
      heaviestKg: number | null;
      repsByWeight: {
        weightKg: number;
        reps: number;
      }[];
    }[];
    preferences: {
      defaultRestSeconds: number;
      /** Show the rest timer. Off by default */
      restTimer: boolean;
      /** Start the rest timer when a working set is marked done */
      autoStartRest: boolean;
      barKg: number;
      collarKg: number;
      /** The active kilo gym, for clients that know no gyms */
      plates: {
        weightKg: number;
        count: number;
      }[];
      /** At least one gym in each unit, one of them active */
      gyms: {
        id: string;
        /** Null shows the app's own name for the unit */
        name: string | null;
        unit: Unit;
        /** The gym the calculator loads sets in this unit from; one per unit */
        active: boolean;
        bars: number[];
        /** The bar the calculator starts on */
        bar: number;
        plates: {
          /** In the gym's unit */
          weight: number;
          /** How many the gym has in all; null for no limit */
          count: number | null;
          /** A colour the lifter picked; null for the usual colour of the weight */
          color: string | null;
        }[];
        /** One collar */
        collar: number;
        collarOn: boolean;
      }[];
      e1rmFormula: E1rmFormula;
      /** Show workouts in progress to followers */
      shareLive: boolean;
      keepScreenOn: boolean;
    };
  };
};
export type ActiveWorkoutDtoOutput = {
  /** The workout in progress, if there is one */
  active: {
    workout: {
      id: string;
      name: string;
      status: Status6;
      startedAt: string;
      endedAt: string | null;
      pausedAt: string | null;
      pausedSeconds: number;
      restStartedAt: string | null;
      /** Clients count the rest timer down to this time */
      restEndsAt: string | null;
      routineId: string | null;
      liveActivityId: string | null;
      activityId: string | null;
      bodyweightKg: number | null;
      feeling: number | null;
      /** Last night's sleep, 1 poor to 5 good */
      sleep: number | null;
      /** Calories over the last day, 1 deficit, 3 balance, 5 surplus */
      calories: number | null;
      /** Stress in life right now, 1 stressful to 5 relaxed */
      stress: number | null;
      notes: string | null;
      timezoneOffsetMinutes: number | null;
      /** Where the workout is done, or null until a client sends it */
      location: {
        /** Latitude in degrees (WGS 84) */
        latitude: number;
        /** Longitude in degrees (WGS 84) */
        longitude: number;
      } | null;
      revision: number;
      summary: {
        durationSeconds: number;
        exerciseCount: number;
        /** Every set checked off, warm-ups and failed sets included */
        setCount: number;
        /** Sets past the warm-up with reps done, failed ones included. Clients before setCount show this */
        workingSets: number;
        /** Reps over every set checked off, warm-ups and failed sets included */
        reps: number;
        /** Weight times reps over every set checked off, warm-ups and failed sets included */
        volumeKg: number;
        recordCount: number;
        topSets: {
          exerciseId: string;
          exerciseName: string;
          weightKg: number;
          reps: number;
        }[];
      } | null;
      blocks: {
        id: string;
        position: number;
        exerciseId: string;
        supersetKey: string | null;
        restSeconds: number | null;
        note: string | null;
        sets: {
          id: string;
          position: number;
          kind: StrengthSetKind;
          weightKg: number | null;
          enteredUnit: EnteredUnit;
          reps: number | null;
          durationSeconds: number | null;
          distanceM: number | null;
          rpe: number | null;
          rir: number | null;
          failed: boolean;
          /** Taken to as many reps as the lifter could do */
          maxReps: boolean;
          note?: string | null;
          /** When the set was checked off; null while open */
          completedAt: string | null;
          targetWeightKg: number | null;
          targetReps: number | null;
          /** The RPE a routine or an earlier session asked for */
          targetRpe: number | null;
        }[];
      }[];
      records: {
        setId: string;
        exerciseId: string;
        kind: Kind7;
        value: number;
        previousValue: number | null;
        weightKg: number;
        reps: number;
      }[];
    };
    context: {
      /** Every exercise the workout uses */
      exercises: {
        id: string;
        /** Stable key of a built-in exercise; null for your own */
        key: string | null;
        name: string;
        equipment: Equipment;
        measure: Measure;
        category: Category;
        unilateral: boolean;
        custom: boolean;
        archived: boolean;
        /** How many of your finished workouts include it */
        useCount: number;
        preference: {
          restSeconds: number | null;
          incrementKg: number | null;
          barKg: number | null;
          effort: Effort;
          warmupScheme:
            | {
                percent: number;
                reps: number;
              }[]
            | null;
          stickyNote: string | null;
        } | null;
      }[];
      /** The last finished session of each exercise */
      previous: {
        exerciseId: string;
        workoutId: string;
        startedAt: string;
        sets: {
          kind: StrengthSetKind;
          weightKg: number | null;
          enteredUnit: EnteredUnit;
          reps: number | null;
          durationSeconds: number | null;
          distanceM: number | null;
          rpe: number | null;
          rir: number | null;
          failed: boolean;
        }[];
      }[];
      /** Bests from earlier workouts, for flagging records as sets are checked */
      bests: {
        exerciseId: string;
        e1rm: number | null;
        heaviestKg: number | null;
        repsByWeight: {
          weightKg: number;
          reps: number;
        }[];
      }[];
      preferences: {
        defaultRestSeconds: number;
        /** Show the rest timer. Off by default */
        restTimer: boolean;
        /** Start the rest timer when a working set is marked done */
        autoStartRest: boolean;
        barKg: number;
        collarKg: number;
        /** The active kilo gym, for clients that know no gyms */
        plates: {
          weightKg: number;
          count: number;
        }[];
        /** At least one gym in each unit, one of them active */
        gyms: {
          id: string;
          /** Null shows the app's own name for the unit */
          name: string | null;
          unit: Unit;
          /** The gym the calculator loads sets in this unit from; one per unit */
          active: boolean;
          bars: number[];
          /** The bar the calculator starts on */
          bar: number;
          plates: {
            /** In the gym's unit */
            weight: number;
            /** How many the gym has in all; null for no limit */
            count: number | null;
            /** A colour the lifter picked; null for the usual colour of the weight */
            color: string | null;
          }[];
          /** One collar */
          collar: number;
          collarOn: boolean;
        }[];
        e1rmFormula: E1rmFormula;
        /** Show workouts in progress to followers */
        shareLive: boolean;
        keepScreenOn: boolean;
      };
    };
  } | null;
};
export type StrengthWorkoutOp =
  | {
      opId: string;
      /** When the edit happened on the client */
      at: string;
      type: Type5;
      name?: string;
      notes?: string | null;
      bodyweightKg?: number | null;
      /** Where the workout is done; null clears it; left out keeps it */
      location?: {
        /** Latitude in degrees (WGS 84) */
        latitude: number;
        /** Longitude in degrees (WGS 84) */
        longitude: number;
      } | null;
      /** true pauses the clock at `at`, false resumes it */
      paused?: boolean;
      /** Start or change the rest timer; null clears it */
      rest?: {
        startedAt: string;
        endsAt: string;
      } | null;
    }
  | {
      opId: string;
      /** When the edit happened on the client */
      at: string;
      type: Type6;
      id: string;
      exerciseId: string;
      position: number;
      supersetKey?: string | null;
      restSeconds?: number | null;
      note?: string | null;
    }
  | {
      opId: string;
      /** When the edit happened on the client */
      at: string;
      type: Type7;
      id: string;
    }
  | {
      opId: string;
      /** When the edit happened on the client */
      at: string;
      type: Type8;
      id: string;
      position: number;
      kind: StrengthSetKind;
      weightKg?: number | null;
      enteredUnit?: EnteredUnit;
      reps?: number | null;
      durationSeconds?: number | null;
      distanceM?: number | null;
      rpe?: number | null;
      rir?: number | null;
      failed?: boolean;
      /** Left out, the set keeps its value */
      maxReps?: boolean;
      note?: string | null;
      completedAt?: string | null;
      targetWeightKg?: number | null;
      targetReps?: number | null;
      /** Left out, the set keeps its value */
      targetRpe?: number | null;
      blockId: string;
    }
  | {
      opId: string;
      /** When the edit happened on the client */
      at: string;
      type: Type9;
      id: string;
    };
export type WorkoutEditDto = {
  revision: number;
  name: string;
  notes: string | null;
  ops: StrengthWorkoutOp[];
};
export type LiveWorkoutViewDtoOutput = {
  athlete: {
    id: string;
    firstName: string;
    lastName: string;
    avatarUrl: string | null;
  };
  status: Status6;
  name: string;
  startedAt: string;
  pausedAt: string | null;
  pausedSeconds: number;
  /** Set once the workout is finished */
  activityId: string | null;
  blocks: {
    exerciseId: string;
    exerciseName: string;
    equipment: Equipment;
    /** The bar the lifter loads for a barbell lift; null for anything else */
    barKg: number | null;
    sets: {
      kind: StrengthSetKind;
      weightKg: number | null;
      enteredUnit: EnteredUnit;
      reps: number | null;
      durationSeconds: number | null;
      distanceM: number | null;
      failed: boolean;
      maxReps: boolean;
      rpe: number | null;
      rir: number | null;
      records: Records[];
    }[];
  }[];
};
export type RoutineListDtoOutput = {
  id: string;
  name: string;
  notes: string | null;
  position: number;
  plan: {
    blocks: {
      exerciseId: string;
      supersetKey?: string | null;
      restSeconds?: number | null;
      note?: string | null;
      sets: {
        kind: StrengthSetKind;
        targetReps?: number | null;
        targetWeightKg?: number | null;
        targetRpe?: number | null;
      }[];
    }[];
  };
  lastUsedAt: string | null;
}[];
export type RoutineInputDto = {
  name: string;
  notes?: string | null;
  position?: number;
  plan: {
    blocks: {
      exerciseId: string;
      supersetKey?: string | null;
      restSeconds?: number | null;
      note?: string | null;
      sets: {
        kind: StrengthSetKind;
        targetReps?: number | null;
        targetWeightKg?: number | null;
        targetRpe?: number | null;
      }[];
    }[];
  };
};
export type RoutineDtoOutput = {
  id: string;
  name: string;
  notes: string | null;
  position: number;
  plan: {
    blocks: {
      exerciseId: string;
      supersetKey?: string | null;
      restSeconds?: number | null;
      note?: string | null;
      sets: {
        kind: StrengthSetKind;
        targetReps?: number | null;
        targetWeightKg?: number | null;
        targetRpe?: number | null;
      }[];
    }[];
  };
  lastUsedAt: string | null;
};
export type StrengthLogImportDto = {
  csv: string;
};
export type StrengthLogImportResponse = {
  importId: string;
  workouts: number;
};
export type StrengthLogImportStatusDtoOutput = {
  importId: string;
  status: Status7;
  total: number;
  processed: number;
  duplicates: number;
};
export type ExercisePreferenceUpdateDto = {
  restSeconds?: number | null;
  incrementKg?: number | null;
  barKg?: number | null;
  effort?: Effort;
  warmupScheme?:
    | {
        percent: number;
        reps: number;
      }[]
    | null;
  stickyNote?: string | null;
};
export type WorkoutOpsDto = {
  ops: StrengthWorkoutOp[];
};
export type WorkoutOpsResultDtoOutput = {
  revision: number;
  /** Op ids applied by this request. Ops seen before are skipped */
  applied: string[];
};
export type WorkoutFinishDto = {
  endedAt: string;
  name?: string;
  notes?: string | null;
  feeling?: number | null;
  /** Last night's sleep, 1 poor to 5 good */
  sleep?: number | null;
  /** Calories over the last day, 1 deficit, 3 balance, 5 surplus */
  calories?: number | null;
  /** Stress in life right now, 1 stressful to 5 relaxed */
  stress?: number | null;
};
export type StravaConnectionDtoOutput = {
  /** How exports reach Strava: the API application when it is approved, else the session cookie */
  method: Method | null;
  api: {
    clientId: string | null;
    /** Whether the application has been approved on Strava */
    connected: boolean;
    athleteName: string | null;
  };
  session: {
    saved: boolean;
  };
};
export type StravaApplicationDto = {
  clientId: string;
  clientSecret: string;
};
export type StravaAuthorizeDto = {
  redirectUri: string;
};
export type StravaAuthorizeResponseDtoOutput = {
  url: string;
};
export type StravaAuthorizeCompleteDto = {
  code: string;
  state: string;
  scope?: string;
};
export type StravaSessionDto = {
  cookie: string;
};
export type StravaExportDtoOutput = {
  /** Whether Strava is connected, so the activity can be sent */
  available: boolean;
  export: {
    status: Status8;
    method: Method | null;
    stravaActivityId: string | null;
    url: string | null;
    /** Why it failed, or what went wrong after Strava had the activity */
    error: string | null;
    updatedAt: string;
  } | null;
};
export type DataExportCreateDto = {
  scope: DataExportScope;
  /** The size in bytes at which the export is split into another zip; 2147483648 if left out */
  partSize?: 1073741824 | 2147483648 | 4294967296;
};
export type DataExportResponseDto = {
  id: string;
  scope: DataExportScope;
  status: DataExportStatus;
  partSize: number;
  progress: {
    activities?: number;
    photos?: number;
    files?: number;
    tables?: number;
    rows?: number;
    bytes?: number;
    /** Stored files the export could not find */
    missing?: number;
  };
  /** The zips to download, in order; empty until the export is ready */
  parts: {
    /** 1 for the first zip */
    index: number;
    /** The file name to save the part as */
    name: string;
    /** Size of the zip in bytes */
    size: number;
    /** SHA-256 of the whole zip, to check a download */
    sha256: string;
    /** Files in the zip */
    files: number;
  }[];
  /** Zips written so far */
  partsWritten: number;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
  /** When the export and its zips are deleted */
  expiresAt: string;
};
export type DataExportListResponseDto = {
  exports: {
    id: string;
    scope: DataExportScope;
    status: DataExportStatus;
    partSize: number;
    progress: {
      activities?: number;
      photos?: number;
      files?: number;
      tables?: number;
      rows?: number;
      bytes?: number;
      /** Stored files the export could not find */
      missing?: number;
    };
    /** The zips to download, in order; empty until the export is ready */
    parts: {
      /** 1 for the first zip */
      index: number;
      /** The file name to save the part as */
      name: string;
      /** Size of the zip in bytes */
      size: number;
      /** SHA-256 of the whole zip, to check a download */
      sha256: string;
      /** Files in the zip */
      files: number;
    }[];
    /** Zips written so far */
    partsWritten: number;
    error: string | null;
    createdAt: string;
    completedAt: string | null;
    /** When the export and its zips are deleted */
    expiresAt: string;
  }[];
};
/**
 * Health check endpoint
 */
export function serverControllerPing(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: PingResponseDtoOutput;
    }>('/ping', {
      ...opts,
    }),
  );
}
/**
 * Server capabilities for client-side parsing and UX
 */
export function capabilitiesControllerGet(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: CapabilitiesDtoOutput;
    }>('/capabilities', {
      ...opts,
    }),
  );
}
/**
 * Upload a FIT, TCX, or GPX activity file
 */
export function uploadControllerUploadActivity(
  {
    body,
  }: {
    body: {
      /** .fit, .tcx, or .gpx activity file */
      file: Blob;
      /** Your own id for this activity, unique for your user. Sending the same externalId again returns the first upload with status 200 and stores nothing. */
      externalId?: string;
      /** Activity name; replaces the one in the file */
      name?: string;
      /** Activity description; replaces the one in the file */
      description?: string;
      /** Activity type; replaces the one read from the file */
      sport?: Sport;
      /** Short name of the app that sent the file, such as zluggish */
      source?: string;
    };
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: ActivityUploadResponseDtoOutput;
        }
      | {
          status: 201;
          data: ActivityUploadResponseDtoOutput;
        }
    >(
      '/upload/activity',
      oazapfts.multipart({
        ...opts,
        method: 'POST',
        body,
      }),
    ),
  );
}
/**
 * Find an activity upload by its externalId
 */
export function uploadControllerFindUploads(
  {
    externalId,
  }: {
    externalId: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityUploadListDtoOutput;
    }>(
      `/uploads${QS.query(
        QS.explode({
          externalId,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
/**
 * Get the processing state of an activity upload
 */
export function uploadControllerGetUpload(
  {
    uploadId,
  }: {
    uploadId: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: ActivityUploadDtoOutput;
        }
      | {
          status: 404;
        }
    >(`/uploads/${encodeURIComponent(uploadId)}`, {
      ...opts,
    }),
  );
}
/**
 * Start a Strava export import
 */
export function stravaImportControllerCreate(
  {
    takeoutArchiveCreateDto,
  }: {
    takeoutArchiveCreateDto: TakeoutArchiveCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 201;
          data: TakeoutImportStatusDtoOutput;
        }
      | {
          status: 413;
        }
    >(
      '/upload/strava/imports',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: takeoutArchiveCreateDto,
      }),
    ),
  );
}
/**
 * List your recent Strava export imports
 */
export function stravaImportControllerList(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: TakeoutImportListDtoOutput;
    }>('/upload/strava/imports', {
      ...opts,
    }),
  );
}
/**
 * Send one chunk of a Strava export
 */
export function stravaImportControllerUploadChunk(
  {
    id,
    offset,
    body,
  }: {
    id: string;
    offset?: number | null;
    body: Blob;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: TakeoutImportStatusDtoOutput;
        }
      | {
          status: 400;
        }
      | {
          status: 409;
        }
    >(
      `/upload/strava/imports/${encodeURIComponent(id)}/archive${QS.query(
        QS.explode({
          offset,
        }),
      )}`,
      {
        ...opts,
        method: 'PUT',
        body,
      },
    ),
  );
}
/**
 * Cancel a Strava export import
 */
export function stravaImportControllerCancel(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/upload/strava/imports/${encodeURIComponent(id)}/cancel`, {
      ...opts,
      method: 'POST',
    }),
  );
}
/**
 * Get Strava export import progress
 */
export function stravaImportControllerGetStatus(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: TakeoutImportStatusDtoOutput;
    }>(`/upload/strava/imports/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
/**
 * Queue depths and worker status
 */
export function jobControllerGetAllJobStatus(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: AllJobStatusResponseDtoOutput;
    }>('/jobs', {
      ...opts,
    }),
  );
}
/**
 * Run a job by hand
 */
export function jobControllerCreateJob(
  {
    jobCreateDto,
  }: {
    jobCreateDto: JobCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(
      '/jobs',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: jobCreateDto,
      }),
    ),
  );
}
/**
 * Recent job execution history
 */
export function jobControllerGetJobHistory(
  {
    limit,
    offset,
  }: {
    limit?: number;
    offset?: number;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: JobHistoryResponseDtoOutput;
    }>(
      `/jobs/history${QS.query(
        QS.explode({
          limit,
          offset,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
/**
 * Control a queue
 */
export function jobControllerRunQueueCommand(
  {
    name,
    queueCommandDto,
  }: {
    name: QueueName;
    queueCommandDto: QueueCommandDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: QueueStatusReportDtoOutput;
    }>(
      `/jobs/${encodeURIComponent(name)}`,
      oazapfts.json({
        ...opts,
        method: 'PUT',
        body: queueCommandDto,
      }),
    ),
  );
}
export function liveActivityControllerList(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LiveActivityListDtoOutput;
    }>('/live-activities', {
      ...opts,
    }),
  );
}
export function liveActivityControllerCreate(
  {
    liveActivityCreateDto,
  }: {
    liveActivityCreateDto: LiveActivityCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: LiveActivityDtoOutput;
    }>(
      '/live-activities',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: liveActivityCreateDto,
      }),
    ),
  );
}
export function liveActivityControllerGetShared(
  {
    token,
    after,
  }: {
    token: string;
    after?: number | null;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LiveActivityDtoOutput;
    }>(
      `/live-activities/shared/${encodeURIComponent(token)}${QS.query(
        QS.explode({
          after,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function liveActivityControllerGet(
  {
    id,
    after,
  }: {
    id: string;
    after?: number | null;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LiveActivityDtoOutput;
    }>(
      `/live-activities/${encodeURIComponent(id)}${QS.query(
        QS.explode({
          after,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function liveActivityControllerUpdate(
  {
    id,
    liveActivityStateDto,
  }: {
    id: string;
    liveActivityStateDto: LiveActivityStateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LiveActivityDtoOutput;
    }>(
      `/live-activities/${encodeURIComponent(id)}`,
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: liveActivityStateDto,
      }),
    ),
  );
}
export function liveActivityControllerDiscard(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/live-activities/${encodeURIComponent(id)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function liveActivityControllerPoints(
  {
    id,
    liveActivityPointsDto,
  }: {
    id: string;
    liveActivityPointsDto: LiveActivityPointsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: LiveActivityAckDtoOutput;
    }>(
      `/live-activities/${encodeURIComponent(id)}/points`,
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: liveActivityPointsDto,
      }),
    ),
  );
}
export function liveActivityControllerShare(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: LiveActivityShareDtoOutput;
    }>(`/live-activities/${encodeURIComponent(id)}/share`, {
      ...opts,
      method: 'POST',
    }),
  );
}
export function liveActivityControllerRevokeShare(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/live-activities/${encodeURIComponent(id)}/share`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * List recent activities
 */
export function activityControllerListRecent(
  {
    cursor,
    limit,
    search,
    tags,
    tagMatch,
  }: {
    cursor?: string;
    limit?: number;
    search?: string;
    tags?: string;
    tagMatch?: 'any' | 'all';
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityListResponseDtoOutput;
    }>(
      `/activities${QS.query(
        QS.explode({
          cursor,
          limit,
          search,
          tags,
          tagMatch,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
/**
 * Create an activity from direct data
 */
export function activityControllerCreate(
  {
    directActivityCreateDto,
  }: {
    directActivityCreateDto: DirectActivityCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: ActivityDtoOutput;
    }>(
      '/activities',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: directActivityCreateDto,
      }),
    ),
  );
}
/**
 * List activity types and their behavior
 */
export function activityControllerListTypes(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityTypeListResponseDtoOutput;
    }>('/activities/types', {
      ...opts,
    }),
  );
}
/**
 * List activity tags and their applicability
 */
export function activityControllerListTags(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityTagListResponseDtoOutput;
    }>('/activities/tags', {
      ...opts,
    }),
  );
}
/**
 * List the best effort of each running and cycling type
 */
export function activityControllerListBestEffortRecords(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: BestEffortRecordListResponseDtoOutput;
    }>('/activities/best-efforts', {
      ...opts,
    }),
  );
}
/**
 * List best efforts over time for a sport
 */
export function activityControllerListBestEfforts(
  {
    sport,
    $type,
  }: {
    sport: BestEffortSport;
    $type: BestEffortType;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: BestEffortListResponseDtoOutput;
    }>(`/activities/best-efforts/${encodeURIComponent(sport)}/${encodeURIComponent($type)}`, {
      ...opts,
    }),
  );
}
/**
 * Get one activity and its route
 */
export function activityControllerGetById(
  {
    id,
    track,
    analysis,
  }: {
    id: string;
    track?: 'simplified';
    analysis?: 'none' | 'splits' | 'profile';
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityDetailDtoOutput;
    }>(
      `/activities/${encodeURIComponent(id)}${QS.query(
        QS.explode({
          track,
          analysis,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
/**
 * Update one activity
 */
export function activityControllerUpdateById(
  {
    id,
    activityUpdateDto,
  }: {
    id: string;
    activityUpdateDto: ActivityUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityDtoOutput;
    }>(
      `/activities/${encodeURIComponent(id)}`,
      oazapfts.json({
        ...opts,
        method: 'PUT',
        body: activityUpdateDto,
      }),
    ),
  );
}
/**
 * Delete one activity
 */
export function activityControllerDeleteById(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/activities/${encodeURIComponent(id)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * List activities matched to the same GPS route
 */
export function activityControllerListMatchedRoutes(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: MatchedRouteListResponseDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/matched-routes`, {
      ...opts,
    }),
  );
}
/**
 * List ready images attached to an activity
 */
export function activityImageControllerList(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityImageListDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/images`, {
      ...opts,
    }),
  );
}
/**
 * Upload an image to an activity
 */
export function activityImageControllerUpload(
  {
    id,
    caption,
    filename,
    body,
  }: {
    id: string;
    caption?: string;
    filename?: string;
    body: Blob;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: ActivityImageDtoOutput;
    }>(
      `/activities/${encodeURIComponent(id)}/images${QS.query(
        QS.explode({
          caption,
          filename,
        }),
      )}`,
      {
        ...opts,
        method: 'POST',
        body,
      },
    ),
  );
}
export function activityImageControllerUpdate(
  {
    activityId,
    imageId,
    activityImageUpdateDto,
  }: {
    activityId: string;
    imageId: string;
    activityImageUpdateDto: ActivityImageUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityImageDtoOutput;
    }>(
      `/activities/${encodeURIComponent(activityId)}/images/${encodeURIComponent(imageId)}`,
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: activityImageUpdateDto,
      }),
    ),
  );
}
export function activityImageControllerDelete(
  {
    activityId,
    imageId,
  }: {
    activityId: string;
    imageId: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/activities/${encodeURIComponent(activityId)}/images/${encodeURIComponent(imageId)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * Read an image or video variant
 */
export function activityImageControllerFile(
  {
    imageId,
    variant,
  }: {
    imageId: string;
    variant: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchBlob<
      | {
          status: 200;
          data: Blob;
        }
      | {
          status: 206;
          data: Blob;
        }
      | {
          status: 304;
        }
      | {
          status: 403;
        }
      | {
          status: 404;
        }
      | {
          status: 416;
        }
    >(`/activity-images/${encodeURIComponent(imageId)}/${encodeURIComponent(variant)}`, {
      ...opts,
    }),
  );
}
/**
 * Start adding a video to an activity
 */
export function activityVideoControllerCreate(
  {
    id,
    activityVideoCreateDto,
  }: {
    id: string;
    activityVideoCreateDto: ActivityVideoCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 201;
          data: ActivityVideoUploadDtoOutput;
        }
      | {
          status: 400;
        }
      | {
          status: 413;
        }
    >(
      `/activities/${encodeURIComponent(id)}/videos`,
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: activityVideoCreateDto,
      }),
    ),
  );
}
/**
 * List the videos of one of your activities that are not ready to watch
 */
export function activityVideoControllerList(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: ActivityUnfinishedVideoListDtoOutput;
        }
      | {
          status: 404;
        }
    >(`/activities/${encodeURIComponent(id)}/videos`, {
      ...opts,
    }),
  );
}
/**
 * Get the upload and conversion of one of your videos
 */
export function activityVideoControllerGet(
  {
    activityId,
    videoId,
  }: {
    activityId: string;
    videoId: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityVideoUploadDtoOutput;
    }>(`/activities/${encodeURIComponent(activityId)}/videos/${encodeURIComponent(videoId)}`, {
      ...opts,
    }),
  );
}
/**
 * Send one chunk of a video
 */
export function activityVideoControllerUploadChunk(
  {
    activityId,
    videoId,
    offset,
    body,
  }: {
    activityId: string;
    videoId: string;
    offset?: number | null;
    body: Blob;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: ActivityVideoUploadDtoOutput;
        }
      | {
          status: 400;
        }
      | {
          status: 409;
        }
    >(
      `/activities/${encodeURIComponent(activityId)}/videos/${encodeURIComponent(videoId)}/upload${QS.query(
        QS.explode({
          offset,
        }),
      )}`,
      {
        ...opts,
        method: 'PUT',
        body,
      },
    ),
  );
}
export function authControllerCapabilities(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: AuthCapabilitiesDtoOutput;
    }>('/auth/capabilities', {
      ...opts,
    }),
  );
}
export function authControllerSetupStatus(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: SetupStatusDtoOutput;
    }>('/auth/setup', {
      ...opts,
    }),
  );
}
export function authControllerSetup(
  {
    setupCredentialsDto,
  }: {
    setupCredentialsDto: SetupCredentialsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: AuthSessionDtoOutput;
    }>(
      '/auth/setup',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: setupCredentialsDto,
      }),
    ),
  );
}
export function authControllerVerifySetupToken(
  {
    setupTokenCredentialsDto,
  }: {
    setupTokenCredentialsDto: SetupTokenCredentialsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: SetupTicketDtoOutput;
    }>(
      '/auth/setup/verify',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: setupTokenCredentialsDto,
      }),
    ),
  );
}
export function authControllerValidateSetupTicket(
  {
    setupTicketCredentialsDto,
  }: {
    setupTicketCredentialsDto: SetupTicketCredentialsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: SetupValidationDtoOutput;
    }>(
      '/auth/setup/validate',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: setupTicketCredentialsDto,
      }),
    ),
  );
}
export function authControllerLogin(
  {
    credentialsDto,
  }: {
    credentialsDto: CredentialsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: AuthSessionDtoOutput;
    }>(
      '/auth/login',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: credentialsDto,
      }),
    ),
  );
}
export function authControllerRegister(
  {
    registrationCredentialsDto,
  }: {
    registrationCredentialsDto: RegistrationCredentialsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: AuthSessionDtoOutput;
    }>(
      '/auth/register',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: registrationCredentialsDto,
      }),
    ),
  );
}
export function authControllerMe(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: AuthUserDtoOutput;
    }>('/auth/me', {
      ...opts,
    }),
  );
}
export function authControllerLogout(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchText('/auth/logout', {
      ...opts,
      method: 'POST',
    }),
  );
}
export function authControllerActivityEventsTicket(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: ActivityEventsTicketDtoOutput;
    }>('/auth/activity-events-ticket', {
      ...opts,
      method: 'POST',
    }),
  );
}
export function authControllerJobEventsTicket(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: ActivityEventsTicketDtoOutput;
    }>('/auth/job-events-ticket', {
      ...opts,
      method: 'POST',
    }),
  );
}
export function userControllerList(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchText('/users', {
      ...opts,
    }),
  );
}
export function userControllerCreate(
  {
    userCreateDto,
  }: {
    userCreateDto: UserCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(
      '/users',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: userCreateDto,
      }),
    ),
  );
}
export function userControllerUpdateMe(
  {
    userUpdateDto,
  }: {
    userUpdateDto: UserUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(
      '/users/me',
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: userUpdateDto,
      }),
    ),
  );
}
export function userControllerUploadAvatar(
  {
    body,
  }: {
    body: {
      file: Blob;
    };
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(
      '/users/me/avatar',
      oazapfts.multipart({
        ...opts,
        method: 'POST',
        body,
      }),
    ),
  );
}
export function userControllerDeleteAvatar(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchText('/users/me/avatar', {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function userControllerAvatarFile(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchBlob<
      | {
          status: 200;
          data: Blob;
        }
      | {
          status: 206;
          data: Blob;
        }
      | {
          status: 304;
        }
      | {
          status: 404;
        }
      | {
          status: 416;
        }
    >(`/users/${encodeURIComponent(id)}/avatar`, {
      ...opts,
    }),
  );
}
export function socialControllerPeople(
  {
    query,
  }: {
    query?: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: PeopleListDtoOutput;
    }>(
      `/people${QS.query(
        QS.explode({
          query,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerPerson(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: PersonDtoOutput;
    }>(`/people/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
export function socialControllerActivities(
  {
    id,
    cursor,
    limit,
    search,
    tags,
    tagMatch,
    track,
  }: {
    id: string;
    cursor?: string;
    limit?: number;
    search?: string;
    tags?: string;
    tagMatch?: 'any' | 'all';
    track?: 'none';
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityListResponseDtoOutput;
    }>(
      `/people/${encodeURIComponent(id)}/activities${QS.query(
        QS.explode({
          cursor,
          limit,
          search,
          tags,
          tagMatch,
          track,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerSend(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/people/${encodeURIComponent(id)}/follow-request`, {
      ...opts,
      method: 'POST',
    }),
  );
}
export function socialControllerCancel(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/people/${encodeURIComponent(id)}/follow-request`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function socialControllerUnfollow(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/people/${encodeURIComponent(id)}/follow`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function socialControllerBlock(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/people/${encodeURIComponent(id)}/block`, {
      ...opts,
      method: 'PUT',
    }),
  );
}
export function socialControllerUnblock(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/people/${encodeURIComponent(id)}/block`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function socialControllerRequests(
  {
    direction,
  }: {
    direction?: 'incoming' | 'outgoing';
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: RequestListDtoOutput;
    }>(
      `/follow-requests${QS.query(
        QS.explode({
          direction,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerAccept(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/follow-requests/${encodeURIComponent(id)}/accept`, {
      ...opts,
      method: 'POST',
    }),
  );
}
export function socialControllerIgnore(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/follow-requests/${encodeURIComponent(id)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function socialControllerFeed(
  {
    cursor,
    limit,
    search,
    tags,
    tagMatch,
  }: {
    cursor?: string;
    limit?: number;
    search?: string;
    tags?: string;
    tagMatch?: 'any' | 'all';
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityListResponseDtoOutput;
    }>(
      `/feed${QS.query(
        QS.explode({
          cursor,
          limit,
          search,
          tags,
          tagMatch,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerLike(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LikeStateDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/like`, {
      ...opts,
      method: 'PUT',
    }),
  );
}
export function socialControllerUnlike(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LikeStateDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/like`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function socialControllerLikers(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LikerListDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/likes`, {
      ...opts,
    }),
  );
}
export function socialControllerNotifications(
  {
    limit,
  }: {
    limit?: number;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: NotificationListDtoOutput;
    }>(
      `/notifications${QS.query(
        QS.explode({
          limit,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerMarkNotificationsRead(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: NotificationsReadDtoOutput;
    }>('/notifications/read', {
      ...opts,
      method: 'PATCH',
    }),
  );
}
export function socialControllerComments(
  {
    id,
    cursor,
    limit,
  }: {
    id: string;
    cursor?: string;
    limit?: number;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: CommentListDtoOutput;
    }>(
      `/activities/${encodeURIComponent(id)}/comments${QS.query(
        QS.explode({
          cursor,
          limit,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerComment(
  {
    id,
    commentCreateDto,
  }: {
    id: string;
    commentCreateDto: CommentCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: CommentDtoOutput;
    }>(
      `/activities/${encodeURIComponent(id)}/comments`,
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: commentCreateDto,
      }),
    ),
  );
}
export function socialControllerUpdateComment(
  {
    activityId,
    commentId,
    commentUpdateDto,
  }: {
    activityId: string;
    commentId: string;
    commentUpdateDto: CommentUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: CommentDtoOutput;
    }>(
      `/activities/${encodeURIComponent(activityId)}/comments/${encodeURIComponent(commentId)}`,
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: commentUpdateDto,
      }),
    ),
  );
}
export function socialControllerDeleteComment(
  {
    activityId,
    commentId,
  }: {
    activityId: string;
    commentId: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/activities/${encodeURIComponent(activityId)}/comments/${encodeURIComponent(commentId)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function socialControllerActivityTotals(
  {
    id,
    timeZone,
  }: {
    id: string;
    timeZone?: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActivityTotalsDtoOutput;
    }>(
      `/people/${encodeURIComponent(id)}/activities/totals${QS.query(
        QS.explode({
          timeZone,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function socialControllerRecords(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ProfileRecordsDtoOutput;
    }>(`/people/${encodeURIComponent(id)}/records`, {
      ...opts,
    }),
  );
}
export function strengthControllerGetPreferences(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StrengthPreferencesDtoOutput;
    }>('/strength/preferences', {
      ...opts,
    }),
  );
}
export function strengthControllerUpdatePreferences(
  {
    strengthPreferencesUpdateDto,
  }: {
    strengthPreferencesUpdateDto: StrengthPreferencesUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StrengthPreferencesDtoOutput;
    }>(
      '/strength/preferences',
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: strengthPreferencesUpdateDto,
      }),
    ),
  );
}
export function strengthControllerListExercises(
  {
    q,
  }: {
    q?: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ExerciseListDtoOutput;
    }>(
      `/strength/exercises${QS.query(
        QS.explode({
          q,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function strengthControllerCreateExercise(
  {
    exerciseCreateDto,
  }: {
    exerciseCreateDto: ExerciseCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: ExerciseDtoOutput;
    }>(
      '/strength/exercises',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: exerciseCreateDto,
      }),
    ),
  );
}
export function strengthControllerListBests(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StrengthBestsDtoOutput;
    }>('/strength/bests', {
      ...opts,
    }),
  );
}
export function strengthControllerGetExercise(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ExerciseDetailDtoOutput;
    }>(`/strength/exercises/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
export function strengthControllerUpdateExercise(
  {
    id,
    exerciseUpdateDto,
  }: {
    id: string;
    exerciseUpdateDto: ExerciseUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ExerciseDtoOutput;
    }>(
      `/strength/exercises/${encodeURIComponent(id)}`,
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: exerciseUpdateDto,
      }),
    ),
  );
}
export function strengthControllerGetExerciseContext(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ExerciseContextDtoOutput;
    }>(`/strength/exercises/${encodeURIComponent(id)}/context`, {
      ...opts,
    }),
  );
}
export function strengthControllerListWorkouts(
  {
    cursor,
    limit,
  }: {
    cursor?: string;
    limit?: number;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: WorkoutListDtoOutput;
    }>(
      `/strength/workouts${QS.query(
        QS.explode({
          cursor,
          limit,
        }),
      )}`,
      {
        ...opts,
      },
    ),
  );
}
export function strengthControllerStart(
  {
    workoutCreateDto,
  }: {
    workoutCreateDto: WorkoutCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: WorkoutWithContextDtoOutput;
    }>(
      '/strength/workouts',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: workoutCreateDto,
      }),
    ),
  );
}
export function strengthControllerGetActive(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ActiveWorkoutDtoOutput;
    }>('/strength/workouts/active', {
      ...opts,
    }),
  );
}
export function strengthControllerGet(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: WorkoutWithContextDtoOutput;
    }>(`/strength/workouts/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
export function strengthControllerEditFinished(
  {
    id,
    workoutEditDto,
  }: {
    id: string;
    workoutEditDto: WorkoutEditDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: WorkoutWithContextDtoOutput;
    }>(
      `/strength/workouts/${encodeURIComponent(id)}`,
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: workoutEditDto,
      }),
    ),
  );
}
export function strengthControllerDiscard(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/strength/workouts/${encodeURIComponent(id)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
export function strengthControllerGetLive(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: LiveWorkoutViewDtoOutput;
    }>(`/strength/workouts/${encodeURIComponent(id)}/live`, {
      ...opts,
    }),
  );
}
export function strengthControllerListRoutines(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: RoutineListDtoOutput;
    }>('/strength/routines', {
      ...opts,
    }),
  );
}
export function strengthControllerCreateRoutine(
  {
    routineInputDto,
  }: {
    routineInputDto: RoutineInputDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 201;
      data: RoutineDtoOutput;
    }>(
      '/strength/routines',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: routineInputDto,
      }),
    ),
  );
}
export function strengthControllerImportStrengthLog(
  {
    strengthLogImportDto,
  }: {
    strengthLogImportDto: StrengthLogImportDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 202;
      data: StrengthLogImportResponse;
    }>(
      '/strength/import/strengthlog',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: strengthLogImportDto,
      }),
    ),
  );
}
export function strengthControllerGetStrengthLogImport(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StrengthLogImportStatusDtoOutput;
    }>(`/strength/import/strengthlog/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
export function strengthControllerUpdateExercisePreference(
  {
    id,
    exercisePreferenceUpdateDto,
  }: {
    id: string;
    exercisePreferenceUpdateDto: ExercisePreferenceUpdateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: ExerciseDtoOutput;
    }>(
      `/strength/exercises/${encodeURIComponent(id)}/preference`,
      oazapfts.json({
        ...opts,
        method: 'PATCH',
        body: exercisePreferenceUpdateDto,
      }),
    ),
  );
}
export function strengthControllerApplyOps(
  {
    id,
    workoutOpsDto,
  }: {
    id: string;
    workoutOpsDto: WorkoutOpsDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: WorkoutOpsResultDtoOutput;
    }>(
      `/strength/workouts/${encodeURIComponent(id)}/ops`,
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: workoutOpsDto,
      }),
    ),
  );
}
export function strengthControllerFinish(
  {
    id,
    workoutFinishDto,
  }: {
    id: string;
    workoutFinishDto: WorkoutFinishDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: WorkoutWithContextDtoOutput;
    }>(
      `/strength/workouts/${encodeURIComponent(id)}/finish`,
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: workoutFinishDto,
      }),
    ),
  );
}
export function strengthControllerUpdateRoutine(
  {
    id,
    routineInputDto,
  }: {
    id: string;
    routineInputDto: RoutineInputDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: RoutineDtoOutput;
    }>(
      `/strength/routines/${encodeURIComponent(id)}`,
      oazapfts.json({
        ...opts,
        method: 'PUT',
        body: routineInputDto,
      }),
    ),
  );
}
export function strengthControllerDeleteRoutine(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/strength/routines/${encodeURIComponent(id)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * Start a Kondis takeout import
 */
export function kondisImportControllerCreate(
  {
    takeoutArchiveCreateDto,
  }: {
    takeoutArchiveCreateDto: TakeoutArchiveCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 201;
          data: TakeoutImportStatusDtoOutput;
        }
      | {
          status: 413;
        }
    >(
      '/upload/kondis/imports',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: takeoutArchiveCreateDto,
      }),
    ),
  );
}
/**
 * List your recent Kondis takeout imports
 */
export function kondisImportControllerList(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: TakeoutImportListDtoOutput;
    }>('/upload/kondis/imports', {
      ...opts,
    }),
  );
}
/**
 * Send one chunk of a Kondis takeout
 */
export function kondisImportControllerUploadChunk(
  {
    id,
    offset,
    body,
  }: {
    id: string;
    offset?: number | null;
    body: Blob;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: TakeoutImportStatusDtoOutput;
        }
      | {
          status: 400;
        }
      | {
          status: 409;
        }
    >(
      `/upload/kondis/imports/${encodeURIComponent(id)}/archive${QS.query(
        QS.explode({
          offset,
        }),
      )}`,
      {
        ...opts,
        method: 'PUT',
        body,
      },
    ),
  );
}
/**
 * Cancel a Kondis takeout import
 */
export function kondisImportControllerCancel(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/upload/kondis/imports/${encodeURIComponent(id)}/cancel`, {
      ...opts,
      method: 'POST',
    }),
  );
}
/**
 * Get Kondis takeout import progress
 */
export function kondisImportControllerGetStatus(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: TakeoutImportStatusDtoOutput;
    }>(`/upload/kondis/imports/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
/**
 * How your account is connected to Strava
 */
export function stravaControllerGetConnection(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaConnectionDtoOutput;
    }>('/strava/connection', {
      ...opts,
    }),
  );
}
/**
 * Save your Strava API application
 */
export function stravaControllerSaveApplication(
  {
    stravaApplicationDto,
  }: {
    stravaApplicationDto: StravaApplicationDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaConnectionDtoOutput;
    }>(
      '/strava/application',
      oazapfts.json({
        ...opts,
        method: 'PUT',
        body: stravaApplicationDto,
      }),
    ),
  );
}
/**
 * Forget your Strava API application and its access
 */
export function stravaControllerRemoveApplication(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaConnectionDtoOutput;
    }>('/strava/application', {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * Start approving your Strava API application
 */
export function stravaControllerAuthorize(
  {
    stravaAuthorizeDto,
  }: {
    stravaAuthorizeDto: StravaAuthorizeDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaAuthorizeResponseDtoOutput;
    }>(
      '/strava/authorize',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: stravaAuthorizeDto,
      }),
    ),
  );
}
/**
 * Finish approving your Strava API application
 */
export function stravaControllerCompleteAuthorization(
  {
    stravaAuthorizeCompleteDto,
  }: {
    stravaAuthorizeCompleteDto: StravaAuthorizeCompleteDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaConnectionDtoOutput;
    }>(
      '/strava/authorize/complete',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: stravaAuthorizeCompleteDto,
      }),
    ),
  );
}
/**
 * Save a Strava session cookie after checking it with Strava
 */
export function stravaControllerSaveSession(
  {
    stravaSessionDto,
  }: {
    stravaSessionDto: StravaSessionDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaConnectionDtoOutput;
    }>(
      '/strava/session',
      oazapfts.json({
        ...opts,
        method: 'PUT',
        body: stravaSessionDto,
      }),
    ),
  );
}
/**
 * Forget your Strava session cookie
 */
export function stravaControllerRemoveSession(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaConnectionDtoOutput;
    }>('/strava/session', {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * An activity's export to Strava
 */
export function stravaControllerGetExport(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: StravaExportDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/strava`, {
      ...opts,
    }),
  );
}
/**
 * Send an activity to Strava
 */
export function stravaControllerQueueExport(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 202;
      data: StravaExportDtoOutput;
    }>(`/activities/${encodeURIComponent(id)}/strava`, {
      ...opts,
      method: 'POST',
    }),
  );
}
/**
 * Start an export
 */
export function exportControllerCreate(
  {
    dataExportCreateDto,
  }: {
    dataExportCreateDto: DataExportCreateDto;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 202;
          data: DataExportResponseDto;
        }
      | {
          status: 403;
        }
      | {
          status: 409;
        }
    >(
      '/exports',
      oazapfts.json({
        ...opts,
        method: 'POST',
        body: dataExportCreateDto,
      }),
    ),
  );
}
/**
 * List exports
 */
export function exportControllerList(opts?: Oazapfts.RequestOpts) {
  return oazapfts.ok(
    oazapfts.fetchJson<{
      status: 200;
      data: DataExportListResponseDto;
    }>('/exports', {
      ...opts,
    }),
  );
}
/**
 * Get an export
 */
export function exportControllerGet(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchJson<
      | {
          status: 200;
          data: DataExportResponseDto;
        }
      | {
          status: 404;
        }
    >(`/exports/${encodeURIComponent(id)}`, {
      ...opts,
    }),
  );
}
/**
 * Delete an export
 */
export function exportControllerDelete(
  {
    id,
  }: {
    id: string;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchText(`/exports/${encodeURIComponent(id)}`, {
      ...opts,
      method: 'DELETE',
    }),
  );
}
/**
 * Download one zip of an export
 */
export function exportControllerDownloadPart(
  {
    id,
    index,
  }: {
    id: string;
    index: number;
  },
  opts?: Oazapfts.RequestOpts,
) {
  return oazapfts.ok(
    oazapfts.fetchBlob<
      | {
          status: 200;
          data: Blob;
        }
      | {
          status: 206;
          data: Blob;
        }
      | {
          status: 404;
        }
      | {
          status: 409;
        }
      | {
          status: 416;
        }
    >(`/exports/${encodeURIComponent(id)}/parts/${encodeURIComponent(index)}`, {
      ...opts,
    }),
  );
}
export enum Sport {
  AlpineSki = 'alpine_ski',
  BackcountrySki = 'backcountry_ski',
  Badminton = 'badminton',
  Basketball = 'basketball',
  Canoeing = 'canoeing',
  Cricket = 'cricket',
  CrossCountrySki = 'cross_country_ski',
  Crossfit = 'crossfit',
  Dance = 'dance',
  EBikeRide = 'e_bike_ride',
  Elliptical = 'elliptical',
  EMountainBikeRide = 'e_mountain_bike_ride',
  Golf = 'golf',
  GravelRide = 'gravel_ride',
  Handcycle = 'handcycle',
  HighIntensityIntervalTraining = 'high_intensity_interval_training',
  Hike = 'hike',
  IceSkate = 'ice_skate',
  InlineSkate = 'inline_skate',
  Kayaking = 'kayaking',
  Kitesurf = 'kitesurf',
  MountainBikeRide = 'mountain_bike_ride',
  Padel = 'padel',
  PhysicalTherapy = 'physical_therapy',
  Pickleball = 'pickleball',
  Pilates = 'pilates',
  Racquetball = 'racquetball',
  Ride = 'ride',
  RockClimbing = 'rock_climbing',
  RollerSki = 'roller_ski',
  Rowing = 'rowing',
  Run = 'run',
  Sail = 'sail',
  Skateboard = 'skateboard',
  Snowboard = 'snowboard',
  Snowshoe = 'snowshoe',
  Soccer = 'soccer',
  Squash = 'squash',
  StairStepper = 'stair_stepper',
  StandUpPaddling = 'stand_up_paddling',
  Surfing = 'surfing',
  Swim = 'swim',
  TableTennis = 'table_tennis',
  Tennis = 'tennis',
  TrailRun = 'trail_run',
  Velomobile = 'velomobile',
  VirtualRide = 'virtual_ride',
  VirtualRow = 'virtual_row',
  VirtualRun = 'virtual_run',
  Volleyball = 'volleyball',
  Walk = 'walk',
  WeightTraining = 'weight_training',
  Wheelchair = 'wheelchair',
  Windsurf = 'windsurf',
  Workout = 'workout',
  Yoga = 'yoga',
  Other = 'other',
}
export enum ActivityUploadStatus {
  Queued = 'queued',
  Processing = 'processing',
  Parsed = 'parsed',
  Failed = 'failed',
  Duplicate = 'duplicate',
}
export enum Status {
  Receiving = 'receiving',
  Scanning = 'scanning',
  Uploading = 'uploading',
  Processing = 'processing',
  Completed = 'completed',
  Failed = 'failed',
  Cancelled = 'cancelled',
}
export enum Name {
  ReparseFailedUploads = 'reparse-failed-uploads',
  ReparseAllUploads = 'reparse-all-uploads',
  ReprocessFailedPhotos = 'reprocess-failed-photos',
}
export enum QueueName_Output {
  ActivityParsing = 'activityParsing',
  ActivityEnrichment = 'activityEnrichment',
  ActivityRanking = 'activityRanking',
  BackgroundTask = 'backgroundTask',
  ImageProcessing = 'imageProcessing',
  Storage = 'storage',
  VideoProcessing = 'videoProcessing',
}
export enum Status2 {
  Queued = 'queued',
  Running = 'running',
  Succeeded = 'succeeded',
  Failed = 'failed',
  Skipped = 'skipped',
}
export enum QueueName {
  ActivityParsing = 'activityParsing',
  ActivityEnrichment = 'activityEnrichment',
  ActivityRanking = 'activityRanking',
  BackgroundTask = 'backgroundTask',
  ImageProcessing = 'imageProcessing',
  Storage = 'storage',
  VideoProcessing = 'videoProcessing',
}
export enum Command {
  Pause = 'pause',
  Resume = 'resume',
  Empty = 'empty',
  ClearFailed = 'clear-failed',
}
export enum ActivityType_Output {
  AlpineSki = 'alpine_ski',
  BackcountrySki = 'backcountry_ski',
  Badminton = 'badminton',
  Basketball = 'basketball',
  Canoeing = 'canoeing',
  Cricket = 'cricket',
  CrossCountrySki = 'cross_country_ski',
  Crossfit = 'crossfit',
  Dance = 'dance',
  EBikeRide = 'e_bike_ride',
  Elliptical = 'elliptical',
  EMountainBikeRide = 'e_mountain_bike_ride',
  Golf = 'golf',
  GravelRide = 'gravel_ride',
  Handcycle = 'handcycle',
  HighIntensityIntervalTraining = 'high_intensity_interval_training',
  Hike = 'hike',
  IceSkate = 'ice_skate',
  InlineSkate = 'inline_skate',
  Kayaking = 'kayaking',
  Kitesurf = 'kitesurf',
  MountainBikeRide = 'mountain_bike_ride',
  Padel = 'padel',
  PhysicalTherapy = 'physical_therapy',
  Pickleball = 'pickleball',
  Pilates = 'pilates',
  Racquetball = 'racquetball',
  Ride = 'ride',
  RockClimbing = 'rock_climbing',
  RollerSki = 'roller_ski',
  Rowing = 'rowing',
  Run = 'run',
  Sail = 'sail',
  Skateboard = 'skateboard',
  Snowboard = 'snowboard',
  Snowshoe = 'snowshoe',
  Soccer = 'soccer',
  Squash = 'squash',
  StairStepper = 'stair_stepper',
  StandUpPaddling = 'stand_up_paddling',
  Surfing = 'surfing',
  Swim = 'swim',
  TableTennis = 'table_tennis',
  Tennis = 'tennis',
  TrailRun = 'trail_run',
  Velomobile = 'velomobile',
  VirtualRide = 'virtual_ride',
  VirtualRow = 'virtual_row',
  VirtualRun = 'virtual_run',
  Volleyball = 'volleyball',
  Walk = 'walk',
  WeightTraining = 'weight_training',
  Wheelchair = 'wheelchair',
  Windsurf = 'windsurf',
  Workout = 'workout',
  Yoga = 'yoga',
  Other = 'other',
}
export enum Status3 {
  Recording = 'recording',
  Paused = 'paused',
  Ended = 'ended',
  Discarded = 'discarded',
}
export enum EnteredUnit {
  Kg = 'kg',
  Lb = 'lb',
}
export enum StrengthSetKind {
  Warmup = 'warmup',
  Working = 'working',
  Drop = 'drop',
}
export enum Marks {
  Open = 'open',
  Done = 'done',
  Record = 'record',
}
export enum Equipment {
  Barbell = 'barbell',
  Dumbbell = 'dumbbell',
  Kettlebell = 'kettlebell',
  Machine = 'machine',
  Cable = 'cable',
  Bodyweight = 'bodyweight',
  Other = 'other',
}
export enum WeightUnit {
  Kg = 'kg',
  Lb = 'lb',
}
export enum Kind {
  E1Rm = 'e1rm',
  Heaviest = 'heaviest',
  RepsAtWeight = 'reps_at_weight',
}
export enum ActivityType {
  AlpineSki = 'alpine_ski',
  BackcountrySki = 'backcountry_ski',
  Badminton = 'badminton',
  Basketball = 'basketball',
  Canoeing = 'canoeing',
  Cricket = 'cricket',
  CrossCountrySki = 'cross_country_ski',
  Crossfit = 'crossfit',
  Dance = 'dance',
  EBikeRide = 'e_bike_ride',
  Elliptical = 'elliptical',
  EMountainBikeRide = 'e_mountain_bike_ride',
  Golf = 'golf',
  GravelRide = 'gravel_ride',
  Handcycle = 'handcycle',
  HighIntensityIntervalTraining = 'high_intensity_interval_training',
  Hike = 'hike',
  IceSkate = 'ice_skate',
  InlineSkate = 'inline_skate',
  Kayaking = 'kayaking',
  Kitesurf = 'kitesurf',
  MountainBikeRide = 'mountain_bike_ride',
  Padel = 'padel',
  PhysicalTherapy = 'physical_therapy',
  Pickleball = 'pickleball',
  Pilates = 'pilates',
  Racquetball = 'racquetball',
  Ride = 'ride',
  RockClimbing = 'rock_climbing',
  RollerSki = 'roller_ski',
  Rowing = 'rowing',
  Run = 'run',
  Sail = 'sail',
  Skateboard = 'skateboard',
  Snowboard = 'snowboard',
  Snowshoe = 'snowshoe',
  Soccer = 'soccer',
  Squash = 'squash',
  StairStepper = 'stair_stepper',
  StandUpPaddling = 'stand_up_paddling',
  Surfing = 'surfing',
  Swim = 'swim',
  TableTennis = 'table_tennis',
  Tennis = 'tennis',
  TrailRun = 'trail_run',
  Velomobile = 'velomobile',
  VirtualRide = 'virtual_ride',
  VirtualRow = 'virtual_row',
  VirtualRun = 'virtual_run',
  Volleyball = 'volleyball',
  Walk = 'walk',
  WeightTraining = 'weight_training',
  Wheelchair = 'wheelchair',
  Windsurf = 'windsurf',
  Workout = 'workout',
  Yoga = 'yoga',
  Other = 'other',
}
export enum Status4 {
  Recording = 'recording',
  Paused = 'paused',
  Ended = 'ended',
}
export enum ActivityMapType {
  Route = 'route',
  Heatmap = 'heatmap',
}
export enum ActivityTag_Output {
  Race = 'race',
  LongRun = 'long_run',
  Commute = 'commute',
  Workout = 'workout',
  Competition = 'competition',
  Recovery = 'recovery',
  WithPet = 'with_pet',
  WithKid = 'with_kid',
  ForACause = 'for_a_cause',
}
export enum BestEffortType_Output {
  $400M = '400m',
  $1K = '1k',
  HalfMile = 'half_mile',
  $1Mile = '1_mile',
  $2Miles = '2_miles',
  $5K = '5k',
  $10K = '10k',
  $15K = '15k',
  $10Miles = '10_miles',
  $20K = '20k',
  HalfMarathon = 'half_marathon',
  $30K = '30k',
  Marathon = 'marathon',
  $50K = '50k',
  LongestRide = 'longest_ride',
  BiggestClimb = 'biggest_climb',
  ElevationGain = 'elevation_gain',
  $5Miles = '5_miles',
  $40K = '40k',
  $80K = '80k',
  $50Miles = '50_miles',
  $90K = '90k',
  $100K = '100k',
  $100Miles = '100_miles',
  $180K = '180k',
  Power5S = 'power_5s',
  Power15S = 'power_15s',
  Power30S = 'power_30s',
  Power1M = 'power_1m',
  Power2M = 'power_2m',
  Power3M = 'power_3m',
  Power5M = 'power_5m',
  Power8M = 'power_8m',
  Power10M = 'power_10m',
  Power15M = 'power_15m',
  Power20M = 'power_20m',
  Power30M = 'power_30m',
  Power45M = 'power_45m',
  Power1H = 'power_1h',
  Power2H = 'power_2h',
}
export enum Type {
  LineString = 'LineString',
}
export enum Kind2 {
  Image = 'image',
  Video = 'video',
}
export enum Status5 {
  Uploading = 'uploading',
  Pending = 'pending',
  Processing = 'processing',
  Ready = 'ready',
  Failed = 'failed',
}
export enum ActivityTag {
  Race = 'race',
  LongRun = 'long_run',
  Commute = 'commute',
  Workout = 'workout',
  Competition = 'competition',
  Recovery = 'recovery',
  WithPet = 'with_pet',
  WithKid = 'with_kid',
  ForACause = 'for_a_cause',
}
export enum Type2 {
  Time = 'time',
  Latitude = 'latitude',
  Longitude = 'longitude',
  Altitude = 'altitude',
  Distance = 'distance',
  Speed = 'speed',
  Heartrate = 'heartrate',
  Cadence = 'cadence',
  Power = 'power',
  Temperature = 'temperature',
}
export enum Kind3 {
  E1Rm = 'e1rm',
  Heaviest = 'heaviest',
  RepsAtWeight = 'reps_at_weight',
}
export enum AverageMetric {
  None = 'none',
  Pace = 'pace',
  SwimPace = 'swim_pace',
  Speed = 'speed',
}
export enum BestEffortGroup {
  None = 'none',
  Run = 'run',
  Ride = 'ride',
}
export enum BestEffortSport_Output {
  Run = 'run',
  Ride = 'ride',
}
export enum BestEffortValueKind_Output {
  Duration = 'duration',
  Distance = 'distance',
  Elevation = 'elevation',
  Power = 'power',
}
export enum BestEffortSport {
  Run = 'run',
  Ride = 'ride',
}
export enum BestEffortType {
  $400M = '400m',
  $1K = '1k',
  HalfMile = 'half_mile',
  $1Mile = '1_mile',
  $2Miles = '2_miles',
  $5K = '5k',
  $10K = '10k',
  $15K = '15k',
  $10Miles = '10_miles',
  $20K = '20k',
  HalfMarathon = 'half_marathon',
  $30K = '30k',
  Marathon = 'marathon',
  $50K = '50k',
  LongestRide = 'longest_ride',
  BiggestClimb = 'biggest_climb',
  ElevationGain = 'elevation_gain',
  $5Miles = '5_miles',
  $40K = '40k',
  $80K = '80k',
  $50Miles = '50_miles',
  $90K = '90k',
  $100K = '100k',
  $100Miles = '100_miles',
  $180K = '180k',
  Power5S = 'power_5s',
  Power15S = 'power_15s',
  Power30S = 'power_30s',
  Power1M = 'power_1m',
  Power2M = 'power_2m',
  Power3M = 'power_3m',
  Power5M = 'power_5m',
  Power8M = 'power_8m',
  Power10M = 'power_10m',
  Power15M = 'power_15m',
  Power20M = 'power_20m',
  Power30M = 'power_30m',
  Power45M = 'power_45m',
  Power1H = 'power_1h',
  Power2H = 'power_2h',
}
export enum Kind4 {
  Image = 'image',
  Video = 'video',
}
export enum Type3 {
  LineString = 'LineString',
}
export enum Kind5 {
  E1Rm = 'e1rm',
  Heaviest = 'heaviest',
  RepsAtWeight = 'reps_at_weight',
}
export enum Kind6 {
  Image = 'image',
  Video = 'video',
}
export enum Role {
  Admin = 'admin',
  User = 'user',
}
export enum UnitSystem {
  Metric = 'metric',
  Imperial = 'imperial',
}
export enum Role2 {
  User = 'user',
  Admin = 'admin',
}
export enum Type4 {
  ActivityLike = 'activity_like',
  ActivityComment = 'activity_comment',
  FollowRequest = 'follow_request',
}
export enum Measure {
  WeightReps = 'weight_reps',
  BodyweightReps = 'bodyweight_reps',
  Reps = 'reps',
  Duration = 'duration',
  WeightDuration = 'weight_duration',
  DistanceDuration = 'distance_duration',
}
export enum Category {
  Legs = 'legs',
  Chest = 'chest',
  Back = 'back',
  Shoulders = 'shoulders',
  Arms = 'arms',
  Core = 'core',
  FullBody = 'full_body',
  Conditioning = 'conditioning',
}
export enum Effort {
  None = 'none',
  Rpe = 'rpe',
  Rir = 'rir',
}
export enum Unit {
  Kg = 'kg',
  Lb = 'lb',
}
export enum E1rmFormula {
  Epley = 'epley',
  Brzycki = 'brzycki',
}
export enum Kind7 {
  E1Rm = 'e1rm',
  Heaviest = 'heaviest',
  RepsAtWeight = 'reps_at_weight',
}
export enum Records {
  E1Rm = 'e1rm',
  Heaviest = 'heaviest',
  RepsAtWeight = 'reps_at_weight',
}
export enum Status6 {
  Active = 'active',
  Finished = 'finished',
  Discarded = 'discarded',
}
export enum Type5 {
  WorkoutUpdate = 'workout.update',
}
export enum Type6 {
  BlockUpsert = 'block.upsert',
}
export enum Type7 {
  BlockDelete = 'block.delete',
}
export enum Type8 {
  SetUpsert = 'set.upsert',
}
export enum Type9 {
  SetDelete = 'set.delete',
}
export enum Status7 {
  Processing = 'processing',
  Completed = 'completed',
  Failed = 'failed',
}
export enum Method {
  Api = 'api',
  Session = 'session',
}
export enum Status8 {
  Queued = 'queued',
  Uploading = 'uploading',
  Done = 'done',
  Failed = 'failed',
}
export enum DataExportScope {
  User = 'user',
  Server = 'server',
}
export enum DataExportStatus {
  Queued = 'queued',
  Running = 'running',
  Ready = 'ready',
  Failed = 'failed',
}
