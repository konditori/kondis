import type { ZipReader } from '@zip.js/zip.js';

import { TakeoutSource } from 'src/enum';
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

export const KONDIS_TAKEOUT_AT_STRAVA =
  'This is a Kondis takeout, not a Strava export. Import it under Settings, in Import a Kondis takeout.';
export const NOT_A_KONDIS_TAKEOUT =
  'This is not a Kondis takeout. A Strava export goes under Settings, in Import from Strava.';

/**
List what a takeout archive holds. Each source reads only its own archives, so a file sent to the wrong import fails
with a message that says where it belongs.
*/
export async function scanArchive(
  zip: ZipReader<unknown>,
  source: TakeoutSource,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<ScannedArchive> {
  const { files, entries } = await readArchiveEntries(zip, limits);
  const kondis = isKondisTakeout(files);
  switch (source) {
    case TakeoutSource.Kondis: {
      if (!kondis) {
        throw new Error(NOT_A_KONDIS_TAKEOUT);
      }
      return scanKondisTakeout(files, entries, limits);
    }
    case TakeoutSource.Strava: {
      if (kondis) {
        throw new Error(KONDIS_TAKEOUT_AT_STRAVA);
      }
      return scanStravaTakeout(files, entries, limits);
    }
  }
}
