export class KondisStartupError extends Error {}

export const asErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
Lets the process answer what came in meanwhile. In workerd, reading and writing files, hashing and decompressing are
all done by the time they are awaited, so a long line of such work never lets the event loop look for new requests.
*/
export const letOthersRun = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

export const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ENOTDIR');
