import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

  it('copies the picture and converts only the sound', () => {
    const args = convertArguments('in', 'out.mp4', { ...info, copyVideo: true });

    expect(args).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart']));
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

  it('takes the first video stream that is not cover art', () => {
    expect(convertArguments('in', 'out.mp4', info)).toContain('0:V:0');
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

const idOf = (number: number) => `${String(number).repeat(8)}-1111-4111-8111-111111111111`;

// The Worker's client and the helper's HTTP routes, with programs that only pretend to convert.
describe('the order in which waiting videos are converted', { timeout: 30_000 }, () => {
  let root: string;
  let processor: FfmpegVideoProcessor;
  let client: ReturnType<typeof createWorkerVideoProcessor>;
  let requests: Request[];

  const submit = (number: number, imported?: boolean) =>
    client.submit(idOf(number), new Blob(['video']).stream(), 5, imported);
  const program = async (name: string, script: string) => {
    const path = join(root, name);
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
    return path;
  };
  // Lets the conversions go on, and gives the videos in the order they were started.
  const convertAll = async (...numbers: number[]) => {
    await writeFile(join(root, 'go'), '');
    await vi.waitFor(
      async () => {
        for (const number of numbers) {
          await expect(client.status(idOf(number))).resolves.toMatchObject({ state: 'done' });
        }
      },
      { timeout: 20_000, interval: 20 },
    );
    const started = await readFile(join(root, 'started'), 'utf8');
    return started
      .trim()
      .split('\n')
      .map((path) => Number(path.split('/').at(-2)![0]));
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kondis-video-order-'));
    const probe = JSON.stringify({ streams: [h264], format: { duration: '1' } });
    const image = { data: Buffer.from('image'), info: { width: 1, height: 1 } };
    requests = [];
    processor = new FfmpegVideoProcessor({
      workDir: join(root, 'work'),
      images: { transform: () => Promise.resolve(image) } as never,
      ffprobe: await program('ffprobe', `echo '${probe}'`),
      // Notes the video it is to make, and makes it once it may. It is also asked for the poster.
      ffmpeg: await program(
        'ffmpeg',
        `for output; do :; done
case "$output" in *.mp4) echo "$output" >> '${root}/started';; esac
while [ -d '${root}' ] && [ ! -e '${root}/go' ]; do sleep 0.02; done
echo made > "$output"`,
      ),
    });
    const app = createVideoProcessorApp(processor);
    client = createWorkerVideoProcessor({
      fetch: (request) => {
        requests.push(request);
        return Promise.resolve(app.fetch(request));
      },
    });
  });

  afterEach(async () => {
    processor.close();
    await rm(root, { recursive: true, force: true });
  });

  it('takes the videos added by hand before those of an import, each in the order they came', async () => {
    await submit(1, true);
    await submit(2, true);
    await submit(3, true);
    await submit(4);
    await submit(5);

    // The first one had started already, and is not interrupted.
    await expect(convertAll(1, 2, 3, 4, 5)).resolves.toEqual([1, 4, 5, 2, 3]);
  });

  it('leaves out a waiting video that is removed', async () => {
    await submit(1, true);
    await submit(2, true);
    await submit(3, true);
    await submit(4);
    await submit(5);
    await client.remove(idOf(2));
    await client.remove(idOf(4));

    await expect(convertAll(1, 3, 5)).resolves.toEqual([1, 5, 3]);
  });

  it('takes videos without the header, as an older server sends them, in the order they came', async () => {
    await submit(1);
    await submit(2);
    await submit(3);

    expect(requests.map(({ headers }) => headers.has('x-video-imported'))).toEqual([false, false, false]);
    await expect(convertAll(1, 2, 3)).resolves.toEqual([1, 2, 3]);
  });

  it('marks a video of an import with a header of its own, which an older helper does not read', async () => {
    await submit(1);
    await submit(1, true);

    const [byHand, imported] = requests.map(({ method, url, headers }) => ({
      method,
      url,
      headers: Object.fromEntries(headers),
    }));
    expect(imported).toEqual({ ...byHand, headers: { ...byHand.headers, 'x-video-imported': 'true' } });
  });
});

describe('FfmpegVideoProcessor with programs that fail', { timeout: 30_000 }, () => {
  const id = idOf(1);
  const image = { data: Buffer.from('image'), info: { width: 1, height: 1 } };
  const probed = `echo '${JSON.stringify({ streams: [h264], format: { duration: '1' } })}'`;
  let root: string;
  let processor: FfmpegVideoProcessor;

  const start = async (ffprobe: string, ffmpeg: string, transform = () => Promise.resolve(image)) => {
    for (const [name, script] of Object.entries({ ffprobe, ffmpeg })) {
      await writeFile(join(root, name), `#!/bin/sh\n${script}\n`);
      await chmod(join(root, name), 0o755);
    }
    processor = new FfmpegVideoProcessor({
      workDir: join(root, 'work'),
      images: { transform } as never,
      ffprobe: join(root, 'ffprobe'),
      ffmpeg: join(root, 'ffmpeg'),
    });
  };
  const submit = () => processor.submit(id, new Blob(['video']).stream(), 5);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kondis-video-fail-'));
  });

  afterEach(async () => {
    processor.close();
    await rm(root, { recursive: true, force: true });
  });

  it('refuses a file that ffprobe cannot read', async () => {
    await start('echo "Invalid data" >&2; exit 1', 'exit 0');

    await expect(submit()).rejects.toThrow(UnsupportedVideoError);
  });

  it('does not blame the file when ffprobe is killed or missing', async () => {
    await start('kill -9 $$', 'exit 0');

    await expect(submit()).rejects.not.toBeInstanceOf(UnsupportedVideoError);
    await rm(join(root, 'ffprobe'));
    await expect(submit()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('says that a conversion was killed, with what ffmpeg wrote last', async () => {
    await start(probed, 'echo "frame 12" >&2; kill -9 $$');

    await submit();

    await vi.waitFor(() =>
      expect(processor.status(id)).resolves.toEqual({
        state: 'failed',
        error: `${join(root, 'ffmpeg')} was stopped by SIGKILL: frame 12`,
      }),
    );
  });

  it('leaves the files of a video that is submitted again to the new run', async () => {
    const posters: (() => void)[] = [];
    await start(
      probed,
      'for output; do :; done; echo made > "$output"',
      () =>
        new Promise((resolve) => {
          posters.push(() => resolve(image));
        }),
    );
    await submit();
    await vi.waitFor(() => expect(posters).toHaveLength(2), { timeout: 10_000 });

    // Only one conversion runs at a time, so the second waits until the first has let go.
    await submit();
    for (const resolve of posters.splice(0)) {
      resolve();
    }

    await vi.waitFor(() => expect(posters).toHaveLength(2), { timeout: 10_000 });
    await expect(readFile(join(root, 'work', id, 'source'), 'utf8')).resolves.toBe('video');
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
