import { type ChildProcess, spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { ImageProcessor } from 'src/contracts/image-processor';
import {
  UnsupportedVideoError,
  type VideoOutput,
  type VideoOutputPart,
  type VideoProbe,
  type VideoProcessor,
  type VideoResult,
  type VideoTask,
} from 'src/contracts/video-processor';
import { exactLength } from 'src/utils/streams';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A video that already plays everywhere is only repackaged when its shorter side is at most this.
const COPY_SHORT_EDGE = 1080;
// A converted video's shorter side is at most this.
const TARGET_SHORT_EDGE = 720;
const PROBE_TIMEOUT_MS = 60_000;
const POSTER_TIMEOUT_MS = 60_000;
// Conversion stops when it takes longer than this many times the video's length, and never sooner than an hour.
const CONVERT_TIME_FACTOR = 30;
const CONVERT_MINIMUM_MS = 60 * 60 * 1000;
// What the server never came back for is deleted after this long.
const ABANDONED_MS = 24 * 60 * 60 * 1000;

const MIME_TYPES: Record<VideoOutputPart, string> = {
  video: 'video/mp4',
  preview: 'image/jpeg',
  thumbnail: 'image/webp',
};
const FILES: Record<VideoOutputPart, string> = {
  video: 'video.mp4',
  preview: 'preview.jpg',
  thumbnail: 'thumbnail.webp',
};

type ProbeStream = {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  color_transfer?: string;
  width?: number;
  height?: number;
  duration?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number | string }[];
};
type ProbeOutput = { streams?: ProbeStream[]; format?: { duration?: string } };

export type MediaInfo = VideoProbe & {
  // Whether the picture and the sound already play everywhere, and can be copied as they are.
  copyVideo: boolean;
  copyAudio: boolean;
  // Whether both can, so the video is only repackaged.
  copyable: boolean;
  hasAudio: boolean;
  // The transfer function of high dynamic range video, as phones record by default, or null for ordinary video. HDR
  // needs tone mapping to look right on ordinary screens.
  hdr: string | null;
};

// The transfer functions of HDR video: PQ (HDR10, Dolby Vision) and HLG.
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

/**
What ffprobe says about a file, as the server needs it. Fails with UnsupportedVideoError for a file that is not a
video, or one longer than the server converts.
*/
export const readProbe = (output: ProbeOutput, maximumSeconds = UPLOAD_LIMITS.videoDurationSeconds): MediaInfo => {
  const streams = output.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video?.width || !video.height) {
    throw new UnsupportedVideoError('The file has no video in it');
  }
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const seconds = Number(output.format?.duration ?? video.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new UnsupportedVideoError('The length of the video could not be read');
  }
  if (seconds > maximumSeconds) {
    throw new UnsupportedVideoError(`The video is longer than ${Math.round(maximumSeconds / 60)} minutes`);
  }
  const rotation = Number(
    video.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0,
  );
  const sideways = Math.abs(rotation) % 180 === 90;
  const width = sideways ? video.height : video.width;
  const height = sideways ? video.width : video.height;
  const hdr = HDR_TRANSFERS.has(video.color_transfer ?? '') ? video.color_transfer! : null;
  const copyVideo =
    video.codec_name === 'h264' &&
    video.pix_fmt === 'yuv420p' &&
    !/high 10|4:2:2|4:4:4/i.test(video.profile ?? '') &&
    hdr === null &&
    width % 2 === 0 &&
    height % 2 === 0 &&
    Math.min(width, height) <= COPY_SHORT_EDGE;
  const copyAudio = !audio || audio.codec_name === 'aac';
  return {
    durationMs: Math.round(seconds * 1000),
    width,
    height,
    copyVideo,
    copyAudio,
    copyable: copyVideo && copyAudio,
    hasAudio: Boolean(audio),
    hdr,
  };
};

/*
Maps HDR to ordinary brightness and colours with the Hable curve, through linear light in BT.709. zscale stops at a
frame whose colours are not fully tagged, so the frames are first tagged with the BT.2020 colours all HDR video uses.
*/
const toneMap = (transfer: string) => [
  `setparams=color_trc=${transfer}:color_primaries=bt2020:colorspace=bt2020nc:range=tv`,
  'zscale=t=linear:npl=100',
  'format=gbrpf32le',
  'zscale=p=bt709',
  'tonemap=tonemap=hable:desat=0',
  'zscale=t=bt709:m=bt709:r=tv',
];

/**
The ffmpeg arguments that turn `input` into an MP4 that plays in every browser and phone: H.264 and AAC with the
index at the front, so playback starts before the whole file has arrived. Metadata such as the place it was filmed
is left out. Picture and sound that already play everywhere are copied as they are; only the other is converted.
*/
export const convertArguments = (input: string, output: string, info: MediaInfo): string[] => {
  const common = ['-hide_banner', '-nostdin', '-y', '-protocol_whitelist', 'file', '-i', input];
  const tail = [
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
  ];
  // V leaves out cover art, as readProbe does.
  const maps = ['-map', '0:V:0', ...(info.hasAudio ? ['-map', '0:a:0'] : [])];
  const audio = info.hasAudio ? (info.copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k', '-ac', '2']) : [];
  if (info.copyVideo) {
    return [...common, ...maps, '-c:v', 'copy', ...audio, ...tail, output];
  }
  const edge = TARGET_SHORT_EDGE;
  // Fit the shorter side within the target, after rotation, and keep both sides even as H.264 needs.
  const scale = `scale='if(gte(iw,ih),-2,trunc(min(${edge},iw)/2)*2)':'if(gte(iw,ih),trunc(min(${edge},ih)/2)*2,-2)'`;
  const filters = [scale, ...(info.hdr ? toneMap(info.hdr) : []), 'format=yuv420p'];
  return [
    ...common,
    ...maps,
    '-vf',
    filters.join(','),
    '-fpsmax',
    '60',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-profile:v',
    'high',
    ...(info.hdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : []),
    ...audio,
    ...tail,
    output,
  ];
};

// The share of a conversion that is done, from a line of ffmpeg's -progress output.
export const progressOf = (line: string, durationMs: number): number | undefined => {
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
  if (!match || durationMs <= 0) {
    return undefined;
  }
  // ffmpeg reports out_time_ms in microseconds as well.
  return Math.max(0, Math.min(1, Number(match[1]) / 1000 / durationMs));
};

// Empties a folder without removing it, since in a container it is often a mounted volume.
const emptyFolder = async (folder: string): Promise<void> => {
  await mkdir(folder, { recursive: true });
  for (const entry of await readdir(folder)) {
    await rm(join(folder, entry), { recursive: true, force: true });
  }
};

// A program ran to its end and said that it failed. One that did not start, or was killed, fails with a plain error.
class ExitError extends Error {}

type Task = {
  id: string;
  dir: string;
  info: MediaInfo;
  imported: boolean;
  state: 'queued' | 'running' | 'done' | 'failed';
  progress: number | null;
  error?: string;
  result?: VideoResult;
  child?: ChildProcess;
  cancelled?: boolean;
  touchedAt: number;
};

export type FfmpegVideoProcessorOptions = {
  workDir: string;
  images: Pick<ImageProcessor, 'transform'>;
  concurrency?: number;
  ffmpeg?: string;
  ffprobe?: string;
  maximumSeconds?: number;
};

/**
Converts videos with ffmpeg in a folder of its own, a few at a time. It keeps no state between runs: it empties its
folder when it starts, and a server that asks about a video it has lost hands that video over again.
*/
export class FfmpegVideoProcessor implements VideoProcessor {
  private readonly tasks = new Map<string, Task>();
  private readonly waiting: Task[] = [];
  private running = 0;
  private readonly ready: Promise<void>;
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly options: FfmpegVideoProcessorOptions) {
    this.ready = emptyFolder(options.workDir);
    this.sweeper = setInterval(() => void this.sweep(), 60 * 60 * 1000);
    this.sweeper.unref();
  }

  async submit(id: string, source: ReadableStream<Uint8Array>, size: number, imported = false): Promise<VideoProbe> {
    this.check(id);
    await this.ready;
    await this.remove(id);
    const dir = join(this.options.workDir, id.toLowerCase());
    await mkdir(dir, { recursive: true });
    const input = join(dir, 'source');
    try {
      await source.pipeThrough(exactLength(size)).pipeTo(Writable.toWeb(createWriteStream(input)));
      const info = readProbe(
        JSON.parse(
          await this.execute(
            this.options.ffprobe ?? 'ffprobe',
            [
              '-v',
              'error',
              '-protocol_whitelist',
              'file',
              '-print_format',
              'json',
              '-show_format',
              '-show_streams',
              input,
            ],
            PROBE_TIMEOUT_MS,
          ).catch((error: unknown) => {
            throw error instanceof ExitError
              ? new UnsupportedVideoError('The file is not a video that can be read')
              : error;
          }),
        ) as ProbeOutput,
        this.options.maximumSeconds,
      );
      const task: Task = { id, dir, info, imported, state: 'queued', progress: null, touchedAt: Date.now() };
      this.tasks.set(id, task);
      this.waiting.push(task);
      this.pump();
      return { durationMs: info.durationMs, width: info.width, height: info.height };
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  status(id: string): Promise<VideoTask | undefined> {
    const task = this.tasks.get(id);
    if (!task) {
      return Promise.resolve(undefined);
    }
    task.touchedAt = Date.now();
    switch (task.state) {
      case 'done': {
        return Promise.resolve({ state: 'done', result: task.result! });
      }
      case 'failed': {
        return Promise.resolve({ state: 'failed', error: task.error ?? 'The video could not be converted' });
      }
      default: {
        return Promise.resolve({ state: task.state, progress: task.progress });
      }
    }
  }

  async output(id: string, part: VideoOutputPart): Promise<VideoOutput> {
    const task = this.tasks.get(id);
    if (task?.state !== 'done') {
      throw Object.assign(new Error(`Video ${id} is not converted`), { code: 'ENOENT' });
    }
    const path = join(task.dir, FILES[part]);
    const { size } = await stat(path);
    return { stream: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, size };
  }

  async remove(id: string): Promise<void> {
    this.check(id);
    const task = this.tasks.get(id);
    this.tasks.delete(id);
    if (task) {
      task.cancelled = true;
      const waiting = this.waiting.indexOf(task);
      if (waiting !== -1) {
        this.waiting.splice(waiting, 1);
      }
      task.child?.kill('SIGKILL');
    }
    await rm(join(this.options.workDir, id.toLowerCase()), { recursive: true, force: true });
  }

  close(): void {
    clearInterval(this.sweeper);
    for (const task of this.tasks.values()) {
      task.cancelled = true;
      task.child?.kill('SIGKILL');
    }
  }

  private check(id: string): void {
    if (!ID.test(id)) {
      throw new UnsupportedVideoError('A video is known by a UUID');
    }
  }

  private pump(): void {
    while (this.running < Math.max(1, this.options.concurrency ?? 1) && this.waiting.length > 0) {
      // The videos of an import let the ones people add by hand go first.
      const next = Math.max(
        0,
        this.waiting.findIndex((task) => !task.imported),
      );
      const [task] = this.waiting.splice(next, 1);
      this.running += 1;
      void this.convert(task).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  private async convert(task: Task): Promise<void> {
    task.state = 'running';
    task.progress = 0;
    const input = join(task.dir, 'source');
    const video = join(task.dir, FILES.video);
    try {
      const timeout = Math.max(CONVERT_MINIMUM_MS, task.info.durationMs * CONVERT_TIME_FACTOR);
      await this.execute(
        this.options.ffmpeg ?? 'ffmpeg',
        convertArguments(input, video, task.info),
        timeout,
        task,
        (line) => {
          const progress = progressOf(line, task.info.durationMs);
          if (progress !== undefined) {
            task.progress = progress;
          }
        },
      );
      if (task.cancelled) {
        return;
      }
      const poster = await this.poster(task, video);
      const [preview, thumbnail] = await Promise.all([
        this.options.images.transform(poster, 'preview'),
        this.options.images.transform(poster, 'thumbnail'),
      ]);
      // The video may have been submitted again meanwhile, and the folder is the new run's then.
      if (task.cancelled) {
        return;
      }
      await Promise.all([
        writeFile(join(task.dir, FILES.preview), preview.data),
        writeFile(join(task.dir, FILES.thumbnail), thumbnail.data),
        rm(input, { force: true }),
      ]);
      const { size } = await stat(video);
      task.result = {
        durationMs: task.info.durationMs,
        width: task.info.width,
        height: task.info.height,
        copied: task.info.copyable,
        parts: {
          video: { bytes: size, ...this.videoSize(task.info), mimeType: MIME_TYPES.video },
          preview: { bytes: preview.data.length, ...preview.info, mimeType: MIME_TYPES.preview },
          thumbnail: { bytes: thumbnail.data.length, ...thumbnail.info, mimeType: MIME_TYPES.thumbnail },
        },
      };
      task.state = 'done';
      task.progress = 1;
    } catch (error) {
      if (task.cancelled) {
        return;
      }
      task.state = 'failed';
      task.error = error instanceof Error ? error.message : String(error);
      await rm(input, { force: true });
    }
  }

  // The size a converted video plays at: its own when its picture was copied, else fitted to the target with even sides.
  private videoSize({ width, height, copyVideo }: MediaInfo): { width: number; height: number } {
    if (copyVideo) {
      return { width, height };
    }
    const short = Math.min(width, height);
    const target = Math.floor(Math.min(short, TARGET_SHORT_EDGE) / 2) * 2;
    const long = Math.max(2, Math.round((Math.max(width, height) * target) / short / 2) * 2);
    return width >= height ? { width: long, height: target } : { width: target, height: long };
  }

  // A frame from early in the video, past the black of its first moments, as a JPEG.
  private async poster(task: Task, video: string): Promise<Buffer> {
    const path = join(task.dir, 'poster.jpg');
    const at = Math.min(1, task.info.durationMs / 1000 / 4);
    const frame = (seconds: number) =>
      this.execute(
        this.options.ffmpeg ?? 'ffmpeg',
        [
          '-hide_banner',
          '-nostdin',
          '-y',
          '-protocol_whitelist',
          'file',
          '-ss',
          seconds.toFixed(3),
          '-i',
          video,
          '-frames:v',
          '1',
          '-q:v',
          '2',
          path,
        ],
        POSTER_TIMEOUT_MS,
        task,
      );
    await frame(at).catch(() => frame(0));
    const poster = await readFile(path);
    await rm(path, { force: true });
    if (poster.length === 0) {
      throw new Error('No frame of the video could be read');
    }
    return poster;
  }

  // Runs a program and gives its output. Fails when it exits with an error or takes longer than `timeoutMs`.
  private execute(
    command: string,
    args: string[],
    timeoutMs: number,
    task?: Task,
    onLine?: (line: string) => void,
  ): Promise<string> {
    if (task?.cancelled) {
      return Promise.reject(new Error('The video was removed'));
    }
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      if (task) {
        task.child = child;
      }
      let output = '';
      let errors = '';
      let pending = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout.setEncoding('utf8').on('data', (text: string) => {
        if (onLine) {
          const lines = (pending + text).split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            onLine(line);
          }
        } else {
          output += text;
        }
      });
      // Only the end of what ffmpeg writes to stderr says why it failed.
      child.stderr.setEncoding('utf8').on('data', (text: string) => {
        errors = (errors + text).slice(-4000);
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        if (task?.child === child) {
          task.child = undefined;
        }
        if (code === 0) {
          resolve(output);
          return;
        }
        if (timedOut) {
          reject(new Error(`${command} failed: it took too long`));
        } else if (signal) {
          reject(new Error([`${command} was stopped by ${signal}`, lastLine(errors)].filter(Boolean).join(': ')));
        } else {
          reject(new ExitError(`${command} failed: ${lastLine(errors) || `exit code ${code}`}`));
        }
      });
    });
  }

  private async sweep(): Promise<void> {
    const cutoff = Date.now() - ABANDONED_MS;
    for (const task of this.tasks.values()) {
      if ((task.state === 'done' || task.state === 'failed') && task.touchedAt < cutoff) {
        await this.remove(task.id).catch(() => {});
      }
    }
  }
}

const lastLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .findLast(Boolean)
    ?.slice(0, 300) ?? '';
