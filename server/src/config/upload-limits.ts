const MEBIBYTE = 1024 * 1024;
const GIBIBYTE = 1024 * MEBIBYTE;

export const UPLOAD_LIMITS = {
  activityFileBytes: 64 * MEBIBYTE,
  // The longest text field next to an activity file is a 10,000-character description.
  activityFieldBytes: 64 * 1024,
  zipEntries: 20_000,
  zipEntryBytes: 64 * MEBIBYTE,
  zipExpandedBytes: 512 * MEBIBYTE,
  zipCompressionRatio: 200,
  manifestBytes: 16 * MEBIBYTE,
  manifestRows: 100_000,
  manifestRecordBytes: 64 * 1024,
  activityRecords: 1_000_000,
  activityLaps: 10_000,
  imageFileBytes: 25 * MEBIBYTE,
  avatarFileBytes: 10 * MEBIBYTE,
  imagePixels: 100_000_000,
  // A whole Strava takeout, photos and videos included, sent in chunks that stay well under proxy body limits.
  takeoutArchiveBytes: 32 * GIBIBYTE,
  takeoutChunkBytes: 16 * MEBIBYTE,
  takeoutArchiveEntries: 200_000,
  // A video added to an activity, sent in chunks like a takeout, and the longest one that is converted.
  videoFileBytes: 4 * GIBIBYTE,
  videoChunkBytes: 16 * MEBIBYTE,
  videoDurationSeconds: 30 * 60,
} as const;
