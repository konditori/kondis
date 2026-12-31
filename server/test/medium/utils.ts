import { fileURLToPath } from 'node:url';

import { FitBaseType, FitEncoder } from 'fit-file-parser';

export const activityFixtures = {
  hindasRun: {
    filename: '2015-06-22-run.fit',
    path: fileURLToPath(
      new URL('../../../test/test-assets/activities/running/2015-hindas/2015-06-22-run.fit', import.meta.url),
    ),
  },
} as const;

const MESG_FILE_ID = 0;
const MESG_SESSION = 18;
const MESG_RECORD = 20;
const FIT_SPORT_CYCLING = 2;
const FIT_SUB_SPORT_VIRTUAL_ACTIVITY = 58;

const field = (number: number, baseType: FitBaseType, size: number, value: number) => ({
  number,
  size,
  baseType,
  value,
});
const uint8 = (number: number, value: number) => field(number, FitBaseType.Uint8, 1, value);
const uint16 = (number: number, value: number) => field(number, FitBaseType.Uint16, 2, value);
const uint32 = (number: number, value: number) => field(number, FitBaseType.Uint32, 4, value);
const enumField = (number: number, value: number) => field(number, FitBaseType.Enum, 1, value);

/**
A one-minute virtual ride with power, like the file a Zwift-style server writes. The start time makes each file's
bytes, and so its checksum, distinct.
*/
export const virtualRideFit = (startedAt: Date): Buffer => {
  const encoder = new FitEncoder();
  const fitTime = (offsetSeconds: number) =>
    FitEncoder.toFitTimestamp(new Date(startedAt.getTime() + offsetSeconds * 1000));
  encoder.writeMessage(MESG_FILE_ID, [enumField(0, 4), uint16(1, 255), uint32(4, fitTime(0))]);
  for (let second = 0; second <= 60; second += 10) {
    encoder.writeMessage(MESG_RECORD, [
      uint32(253, fitTime(second)),
      uint32(5, second * 8 * 100), // distance, scale 100
      uint16(7, 200 + second), // power
      uint8(3, 130), // heart_rate
      uint8(4, 88), // cadence
    ]);
  }
  encoder.writeMessage(MESG_SESSION, [
    uint32(253, fitTime(60)),
    uint32(2, fitTime(0)), // start_time
    enumField(5, FIT_SPORT_CYCLING),
    enumField(6, FIT_SUB_SPORT_VIRTUAL_ACTIVITY),
    uint32(7, 60 * 1000), // total_elapsed_time
    uint32(8, 60 * 1000), // total_timer_time
    uint32(9, 480 * 100), // total_distance
    uint16(20, 230), // avg_power
    uint16(21, 260), // max_power
  ]);
  return Buffer.from(encoder.close());
};
