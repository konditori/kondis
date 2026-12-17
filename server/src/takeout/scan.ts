import type { ZipReader } from '@zip.js/zip.js';

import { type KondisStrengthEntries, isKondisTakeout, scanKondisTakeout } from 'src/takeout/kondis-archive';
import {
  type ScannedTakeout,
  TAKEOUT_LIMITS,
  type TakeoutLimits,
  readArchiveEntries,
  scanStravaTakeout,
} from 'src/takeout/strava-archive';

export type ScannedArchive = ScannedTakeout & {
  // Set for a Kondis takeout: the strength files this part holds.
  strength?: KondisStrengthEntries;
};

/**
List what a takeout archive holds, whether Strava or Kondis wrote it.
*/
export async function scanArchive(
  zip: ZipReader<unknown>,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<ScannedArchive> {
  const { files, entries } = await readArchiveEntries(zip, limits);
  return isKondisTakeout(files) ? scanKondisTakeout(files, entries, limits) : scanStravaTakeout(files, entries, limits);
}
