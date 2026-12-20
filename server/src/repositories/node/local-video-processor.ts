import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FfmpegVideoProcessor } from 'src/repositories/node/ffmpeg-video-processor';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';

type Environment = Record<string, string | undefined>;

const runs = (command: string): boolean => spawnSync(command, ['-version'], { stdio: 'ignore' }).status === 0;

/**
Whether the Node server converts videos itself. KONDIS_VIDEO_PROCESSING=false turns it off and =true requires it;
otherwise it is on when ffmpeg and ffprobe can be run.
*/
export const localVideoProcessing = (environment: Environment = process.env): boolean => {
  const setting = environment.KONDIS_VIDEO_PROCESSING;
  if (setting === 'false') {
    return false;
  }
  const found = runs(environment.KONDIS_FFMPEG_PATH || 'ffmpeg') && runs(environment.KONDIS_FFPROBE_PATH || 'ffprobe');
  if (setting === 'true' && !found) {
    throw new Error('KONDIS_VIDEO_PROCESSING is true, but ffmpeg and ffprobe could not be run');
  }
  return found;
};

// The processor of the process that runs the jobs. It empties its folder when it starts.
export const createLocalVideoProcessor = (environment: Environment = process.env): FfmpegVideoProcessor =>
  new FfmpegVideoProcessor({
    workDir: environment.KONDIS_VIDEO_WORK_DIR || join(tmpdir(), 'kondis-video'),
    concurrency: Number(environment.KONDIS_VIDEO_CONCURRENCY || 1),
    ffmpeg: environment.KONDIS_FFMPEG_PATH || 'ffmpeg',
    ffprobe: environment.KONDIS_FFPROBE_PATH || 'ffprobe',
    images: sharpImageProcessor,
  });
