import { Effect } from 'effect';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { FileSizeLimitError } from 'src/contracts/storage.repository';
import { fromPromise } from 'src/effect';
import { type InfrastructureError, JobError } from 'src/errors';
import type { BaseServiceDeps } from 'src/services/base.service';
import type { FitMessages, ParsedActivity } from 'src/types';
import { parseFitMessages } from 'src/utils/fit';
import { asErrorMessage } from 'src/utils/misc';

export type ActivityFileReaderDeps = Pick<
  BaseServiceDeps,
  'fitRepository' | 'gpxRepository' | 'tcxRepository' | 'storageRepository'
>;
const extname = (path: string): string => path.slice(path.lastIndexOf('.'));

// Format decoding and bounded reads shared by imports and metric recomputation.
export class ActivityFileReader {
  constructor(private readonly deps: ActivityFileReaderDeps) {}
  /**
  Decode an activity file into FIT messages; an unreadable or oversized file fails with JobError.
  */
  decode(path: string, contents: Buffer): Effect.Effect<FitMessages, JobError> {
    return Effect.try({
      try: () => this.decodeMessages(path, contents),
      catch: (error) => new JobError({ message: asErrorMessage(error), cause: error }),
    });
  }

  private decodeMessages(path: string, contents: Buffer): FitMessages {
    const extension = extname(path).toLowerCase();
    let messages: FitMessages;

    switch (extension) {
      case '.fit': {
        messages = this.deps.fitRepository.decode(contents);
        break;
      }
      case '.gpx': {
        messages = this.deps.gpxRepository.decode(contents);
        break;
      }
      case '.tcx': {
        messages = this.deps.tcxRepository.decode(contents);
        break;
      }
      default: {
        throw new Error(`Unsupported activity format: ${extension || 'unknown extension'}`);
      }
    }

    this.assertActivityMessageLimits(messages);
    return messages;
  }

  read(path: string): Effect.Effect<Buffer, InfrastructureError | JobError> {
    return fromPromise(() => this.deps.storageRepository.readLimited(path, UPLOAD_LIMITS.activityFileBytes)).pipe(
      Effect.mapError((error) =>
        error.cause instanceof FileSizeLimitError
          ? new JobError({ message: `Activity file exceeds ${UPLOAD_LIMITS.activityFileBytes} bytes` })
          : error,
      ),
    );
  }

  compute(path: string, contents: Buffer): Effect.Effect<ParsedActivity, JobError> {
    return Effect.try({
      try: () => parseFitMessages(this.decodeMessages(path, contents)),
      catch: (error) => new JobError({ message: asErrorMessage(error), cause: error }),
    });
  }

  private assertActivityMessageLimits(messages: FitMessages): void {
    const recordCount = messages.recordMesgs?.length ?? 0;
    if (recordCount > UPLOAD_LIMITS.activityRecords) {
      throw new Error(`Activity contains too many records (maximum ${UPLOAD_LIMITS.activityRecords})`);
    }

    const lapCount = messages.lapMesgs?.length ?? 0;
    if (lapCount > UPLOAD_LIMITS.activityLaps) {
      throw new Error(`Activity contains too many laps (maximum ${UPLOAD_LIMITS.activityLaps})`);
    }
  }
}
