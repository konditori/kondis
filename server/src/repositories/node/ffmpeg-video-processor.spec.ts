import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UnsupportedVideoError, type VideoTask } from 'src/contracts/video-processor';
import { createWorkerVideoProcessor } from 'src/repositories/cloudflare/worker-video-processor';
import {
  convertArguments,
  FfmpegVideoProcessor,
  progressOf,
  readProbe,
  type MediaInfo,
} from 'src/repositories/node/ffmpeg-video-processor';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';
import { createVideoProcessorApp } from 'src/repositories/node/video-processor-app';

const h264 = {
  codec_type: 'video',
  codec_name: 'h264',
  profile: 'High',
  pix_fmt: 'yuv420p',
  width: 1920,
  height: 1080,
};
const aac = { codec_type: 'audio', codec_name: 'aac' };

describe('readProbe', () => {
  it('reads the length and size of a video', () => {
    expect(readProbe({ streams: [h264, aac], format: { duration: '12.3456' } })).toEqual({
      durationMs: 12_346,
      width: 1920,
      height: 1080,
      copyVideo: true,
      copyAudio: true,
      copyable: true,
      hasAudio: true,
      hdr: null,
    });
  });

  it('swaps the sides of a video filmed sideways', () => {
    const portrait = { ...h264, side_data_list: [{ rotation: -90 }] };

    expect(readProbe({ streams: [portrait], format: { duration: '1' } })).toMatchObject({ width: 1080, height: 1920 });
    expect(readProbe({ streams: [{ ...h264, tags: { rotate: '270' } }], format: { duration: '1' } })).toMatchObject({
      width: 1080,
      height: 1920,
    });
  });

  it('passes over cover art for the real video', () => {
    const cover = {
      codec_type: 'video',
      codec_name: 'mjpeg',
      width: 600,
      height: 600,
      disposition: { attached_pic: 1 },
    };

    expect(readProbe({ streams: [cover, h264], format: { duration: '1' } })).toMatchObject({ width: 1920 });
  });

  it.each([
    ['HEVC', { ...h264, codec_name: 'hevc' }],
    ['10-bit H.264', { ...h264, profile: 'High 10', pix_fmt: 'yuv420p10le' }],
    ['larger than 1080p', { ...h264, width: 3840, height: 2160 }],
    ['an odd number of rows', { ...h264, width: 640, height: 361 }],
    ['HDR', { ...h264, color_transfer: 'arib-std-b67' }],
  ])('converts the picture of a video with %s', (_name, video) => {
    expect(readProbe({ streams: [video, aac], format: { duration: '1' } })).toMatchObject({
      copyVideo: false,
      copyAudio: true,
      copyable: false,
    });
  });

  it('converts only the sound when the picture already plays everywhere', () => {
    expect(
      readProbe({ streams: [h264, { codec_type: 'audio', codec_name: 'opus' }], format: { duration: '1' } }),
    ).toMatchObject({ copyVideo: true, copyAudio: false, copyable: false });
  });

  it.each(['smpte2084', 'arib-std-b67'])('knows %s video as HDR', (transfer) => {
    const hevc = { ...h264, codec_name: 'hevc', pix_fmt: 'yuv420p10le', color_transfer: transfer };

    expect(readProbe({ streams: [hevc], format: { duration: '1' } }).hdr).toBe(transfer);
  });

  it('takes a silent video', () => {
    expect(readProbe({ streams: [h264], format: { duration: '1' } })).toMatchObject({
      copyable: true,
      hasAudio: false,
    });
  });

  it.each([
    ['no video in it', { streams: [aac], format: { duration: '1' } }, 'The file has no video in it'],
    ['no length', { streams: [h264], format: {} }, 'The length of the video could not be read'],
    ['a length of zero', { streams: [h264], format: { duration: '0' } }, 'The length of the video could not be read'],
  ])('refuses a file with %s', (_name, output, message) => {
    expect(() => readProbe(output)).toThrow(new UnsupportedVideoError(message));
  });

  it('refuses a video longer than the limit', () => {
    expect(() => readProbe({ streams: [h264], format: { duration: '601' } }, 600)).toThrow(
      'The video is longer than 10 minutes',
    );
  });
});

const filters = (args: string[]) => args[args.indexOf('-vf') + 1];

describe('convertArguments', () => {
  const info: MediaInfo = {
    durationMs: 1000,
    width: 1920,
    height: 1080,
    copyVideo: false,
    copyAudio: false,
    copyable: false,
    hasAudio: true,
    hdr: null,
  };

  it('repackages a video that already plays everywhere', () => {
    const args = convertArguments('in', 'out.mp4', { ...info, copyVideo: true, copyAudio: true, copyable: true });

    expect(args).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'copy', '-movflags', '+faststart']));
    expect(args).not.toContain('libx264');
    expect(args).not.toContain('aac');
    expect(args.at(-1)).toBe('out.mp4');
  });

  it('copies the picture and converts only the sound', () => {
    const args = convertArguments('in', 'out.mp4', { ...info, copyVideo: true });

    expect(args).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'aac']));
    expect(args).not.toContain('libx264');
  });

  it('converts the picture and copies AAC sound', () => {
    const args = convertArguments('in', 'out.mp4', { ...info, copyAudio: true });

    expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-c:a', 'copy']));
  });

  it('tone maps HDR and marks the result as ordinary BT.709', () => {
    const args = convertArguments('in', 'out.mp4', { ...info, hdr: 'arib-std-b67' });

    expect(filters(args)).toContain('setparams=color_trc=arib-std-b67');
    expect(filters(args)).toContain('tonemap=tonemap=hable');
    expect(filters(args).endsWith('format=yuv420p')).toBe(true);
    expect(args).toEqual(expect.arrayContaining(['-color_trc', 'bt709']));
    expect(filters(convertArguments('in', 'out.mp4', info))).not.toContain('tonemap');
  });

  it('converts any other video to H.264 and AAC, with no metadata and only local files', () => {
    const args = convertArguments('in', 'out.mp4', info);

    expect(args).toEqual(expect.arrayContaining(['libx264', 'aac', '-map_metadata', '-1', '+faststart']));
    expect(args.slice(args.indexOf('-protocol_whitelist'), args.indexOf('-protocol_whitelist') + 2)).toEqual([
      '-protocol_whitelist',
      'file',
    ]);
  });

  it('leaves out sound for a silent video', () => {
    const args = convertArguments('in', 'out.mp4', { ...info, hasAudio: false });

    expect(args).not.toContain('0:a:0');
    expect(args).not.toContain('aac');
  });
});

describe('progressOf', () => {
  it('reads how far ffmpeg has come', () => {
    expect(progressOf('out_time_us=2500000', 10_000)).toBe(0.25);
    expect(progressOf('out_time_ms=5000000', 10_000)).toBe(0.5);
  });

  it('stays between none and all', () => {
    expect(progressOf('out_time_us=20000000', 10_000)).toBe(1);
  });

  it('ignores other lines', () => {
    expect(progressOf('frame=12', 10_000)).toBeUndefined();
    expect(progressOf('out_time_us=N/A', 10_000)).toBeUndefined();
  });
});

const testPicture = (size: string) => ['-f', 'lavfi', '-i', `testsrc=duration=2:size=${size}:rate=25`];
const testSound = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2'];

const hasFfmpeg = ['ffmpeg', 'ffprobe'].every((command) => spawnSync(command, ['-version']).status === 0);

// Runs the real thing: the Worker's client, the helper's HTTP routes and ffmpeg.
// Converting takes a few seconds, more when the rest of the suite runs alongside.
describe.skipIf(!hasFfmpeg)('FfmpegVideoProcessor with ffmpeg', { timeout: 60_000 }, () => {
  let root: string;
  let processor: FfmpegVideoProcessor;
  let client: ReturnType<typeof createWorkerVideoProcessor>;

  const makeVideo = async (name: string, args: string[]) => {
    const path = join(root, name);
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, path]);
    expect(result.status, result.stderr.toString()).toBe(0);
    return readFile(path);
  };

  const submit = (id: string, bytes: Uint8Array) =>
    client.submit(id, new Blob([new Uint8Array(bytes)]).stream(), bytes.byteLength);

  const finished = async (id: string): Promise<VideoTask | undefined> => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const task = await client.status(id);
      if (task?.state !== 'queued' && task?.state !== 'running') {
        return task;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('The conversion did not finish');
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'kondis-video-spec-'));
    processor = new FfmpegVideoProcessor({ workDir: join(root, 'work'), images: sharpImageProcessor, concurrency: 2 });
    const app = createVideoProcessorApp(processor);
    client = createWorkerVideoProcessor({ fetch: (request) => Promise.resolve(app.fetch(request)) });
  });

  afterAll(async () => {
    processor.close();
    await rm(root, { recursive: true, force: true });
  });

  it('repackages an H.264 video and makes its poster pictures', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const source = await makeVideo('plain.mp4', [
      ...testPicture('320x240'),
      ...testSound,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
    ]);

    await expect(submit(id, source)).resolves.toEqual({ durationMs: expect.any(Number), width: 320, height: 240 });
    const task = await finished(id);

    expect(task).toMatchObject({ state: 'done', result: { copied: true, width: 320, height: 240 } });
    const video = await client.output(id, 'video');
    const thumbnail = await client.output(id, 'thumbnail');
    expect(new Uint8Array(await new Response(video.stream).arrayBuffer())).toHaveLength(video.size);
    const webp = new Uint8Array(await new Response(thumbnail.stream).arrayBuffer());
    expect(new TextDecoder().decode(webp.slice(8, 12))).toBe('WEBP');
  });

  it('converts a video that does not play everywhere down to 720p', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    const source = await makeVideo('large.mkv', [...testPicture('1280x960'), '-c:v', 'mpeg4', '-q:v', '10']);

    await submit(id, source);
    const task = await finished(id);

    expect(task).toMatchObject({
      state: 'done',
      result: { copied: false, width: 1280, height: 960, parts: { video: { width: 960, height: 720 } } },
    });
  });

  it('tone maps an HLG video and evens out odd sides', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    const source = await makeVideo('hlg.mp4', [
      ...testPicture('321x241'),
      '-vf',
      // 4:4:4 lets the source have odd sides, which 4:2:0 H.264 cannot. Only the transfer is tagged, as in some
      // phone videos, which zscale cannot work with alone.
      'format=yuv444p10le,setparams=color_trc=arib-std-b67',
      '-c:v',
      'libx264',
    ]);

    await submit(id, source);
    const task = await finished(id);

    expect(task).toMatchObject({
      state: 'done',
      result: { copied: false, parts: { video: { width: 320, height: 240 } } },
    });
    const video = await client.output(id, 'video');
    const path = join(root, 'hlg-out.mp4');
    await writeFile(path, new Uint8Array(await new Response(video.stream).arrayBuffer()));
    const probe = spawnSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=width,height,pix_fmt,color_transfer',
      '-of',
      'json',
      path,
    ]);
    expect(JSON.parse(probe.stdout.toString()).streams[0]).toMatchObject({
      width: 320,
      height: 240,
      pix_fmt: 'yuv420p',
      color_transfer: 'bt709',
    });
  });

  it('refuses a file that is not a video', async () => {
    await expect(
      submit('33333333-3333-4333-8333-333333333333', new TextEncoder().encode('not a video')),
    ).rejects.toThrow(UnsupportedVideoError);
    await expect(client.status('33333333-3333-4333-8333-333333333333')).resolves.toBeUndefined();
  });

  it('forgets a video it is told to remove', async () => {
    const id = '44444444-4444-4444-8444-444444444444';
    await submit(
      id,
      await makeVideo('removed.mp4', [...testPicture('160x120'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p']),
    );

    await client.remove(id);

    await expect(client.status(id)).resolves.toBeUndefined();
    await expect(client.remove(id)).resolves.toBeUndefined();
  });
});
