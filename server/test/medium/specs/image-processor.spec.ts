import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createWorkerImageProcessor } from 'src/repositories/cloudflare/worker-image-processor';
import { buildImage } from 'test/medium/build-image';

/*
The real image service, in the image that runs it when self-hosted, but with the code of this checkout. HEIC photos need
heif-dec from that image. test/fixtures/heic/README.md says how the photos were made.
*/
const repository = resolve(import.meta.dirname, '../../../..');
const PORT = 2294;

const RED = [208, 32, 32];
const GREEN = [32, 160, 32];
const BLUE = [32, 64, 208];
const YELLOW = [224, 192, 32];
const WHITE = [255, 255, 255];

const heic = (name: string) => readFile(resolve(repository, `server/test/fixtures/heic/${name}.heic`));

// The portrait photo with another size written in the file than its picture has.
const claiming = async (width: number, height: number) => {
  const photo = Buffer.from(await heic('portrait'));
  const size = photo.indexOf('ispe') + 8;
  photo.writeUInt32BE(width, size);
  photo.writeUInt32BE(height, size + 4);
  return photo;
};

// The colours of the four quarters of an image: top left, top right, bottom left, bottom right.
const quarters = async (image: Buffer): Promise<number[][]> => {
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ].map(([x, y]) => {
    const start = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
    return [...data.subarray(start, start + 3)];
  });
};

const expectQuarters = async (image: Buffer | undefined, expected: number[][]) => {
  const colours = await quarters(image!);
  const furthest = Math.max(
    ...colours.flatMap((colour, quarter) => colour.map((value, index) => Math.abs(value - expected[quarter][index]))),
  );
  expect(furthest, `${JSON.stringify(colours)} is not ${JSON.stringify(expected)}`).toBeLessThan(10);
};

describe('the image service', () => {
  let container: StartedTestContainer;
  let images: ReturnType<typeof createWorkerImageProcessor>;

  beforeAll(async () => {
    const image = await buildImage(() =>
      GenericContainer.fromDockerfile(resolve(repository, 'deployment/workerd'))
        .withTarget('heic')
        .build('kondis-medium-images', { deleteOnExit: false }),
    );
    container = await image
      .withBindMounts([{ source: repository, target: repository, mode: 'ro' }])
      .withWorkingDir(resolve(repository, 'server'))
      .withUser('node')
      .withEnvironment({ KONDIS_IMAGE_PROCESSOR_HOST: '0.0.0.0' })
      .withCommand(['node', '-r', '@swc-node/register', 'scripts/run-typescript.cjs', 'src/bin/image-processor.ts'])
      .withExposedPorts(PORT)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
    const origin = `http://${container.getHost()}:${container.getMappedPort(PORT)}`;
    images = createWorkerImageProcessor({
      fetch: async (request) =>
        fetch(new URL(new URL(request.url).pathname, origin), {
          method: request.method,
          body: await request.arrayBuffer(),
        }),
    });
  }, 300_000);

  afterAll(async () => {
    const { output } = await container.exec(['ls', '/tmp']);
    await container.stop();
    expect(output.split('\n').filter((name) => name.startsWith('kondis-heic-'))).toEqual([]);
  });

  it('turns a portrait HEIC photo upright once', async () => {
    const { metadata, variants } = await images.ingest(await heic('portrait'));

    expect(metadata).toEqual({ format: 'heif', width: 240, height: 320 });
    expect(variants?.preview.info).toEqual({ width: 240, height: 320 });
    expect(variants?.thumbnail.info).toEqual({ width: 188, height: 250 });
    await expectQuarters(variants?.preview.data, [BLUE, RED, YELLOW, GREEN]);
    await expectQuarters(variants?.thumbnail.data, [BLUE, RED, YELLOW, GREEN]);
  });

  it('mirrors a mirrored HEIC photo once', async () => {
    const { variants } = await images.ingest(await heic('mirrored'));

    await expectQuarters(variants?.preview.data, [GREEN, RED, YELLOW, BLUE]);
  });

  it('puts the tiles of a HEIC photo together', async () => {
    const { metadata, variants } = await images.ingest(await heic('tiled'));

    expect(metadata).toEqual({ format: 'heif', width: 1200, height: 900 });
    expect(variants?.preview.info).toEqual({ width: 1200, height: 900 });
    await expectQuarters(variants?.preview.data, [RED, GREEN, BLUE, YELLOW]);
  });

  it('keeps the colours of a 10-bit HEIC photo in Display P3', async () => {
    const { variants } = await images.ingest(await heic('display-p3-10-bit'));

    await expectQuarters(variants?.preview.data, [RED, GREEN, BLUE, YELLOW]);
  });

  it('shows a transparent HEIC photo on white', async () => {
    const { variants } = await images.ingest(await heic('transparent'));

    await expectQuarters(variants?.preview.data, [BLUE, WHITE, BLUE, WHITE]);
  });

  it('takes the main picture of a HEIC file with several', async () => {
    const { metadata, variants } = await images.ingest(await heic('several'));

    expect(metadata).toEqual({ format: 'heif', width: 320, height: 240 });
    await expectQuarters(variants?.preview.data, [RED, GREEN, BLUE, YELLOW]);
  });

  it('makes a profile picture and a single variant of a HEIC photo', async () => {
    const photo = await heic('portrait');

    const avatar = await images.transform(photo, 'avatar');
    const small = await images.transform(avatar.data, 'avatar-small');
    const preview = await images.transform(photo, 'preview');

    expect(small.info).toEqual({ width: 256, height: 256 });
    await expectQuarters(small.data, [BLUE, RED, YELLOW, GREEN]);
    expect(avatar.info).toEqual({ width: 512, height: 512 });
    await expectQuarters(avatar.data, [BLUE, RED, YELLOW, GREEN]);
    await expectQuarters(preview.data, [BLUE, RED, YELLOW, GREEN]);
  });

  it('makes the medium size from the preview of a photo', async () => {
    const { variants } = await images.ingest(await heic('tiled'));

    const medium = await images.transform(variants!.preview.data, 'medium');

    expect(medium.info).toEqual({ width: 1080, height: 810 });
    await expect(sharp(medium.data).metadata()).resolves.toMatchObject({ format: 'webp', width: 1080 });
    await expectQuarters(medium.data, [RED, GREEN, BLUE, YELLOW]);
  });

  it('says why a HEIC photo that was cut off has no preview, and refuses it as a profile picture', async () => {
    const photo = await heic('tiled');
    const cut = photo.subarray(0, Math.floor((photo.length * 2) / 3));

    const { metadata, variants, error } = await images.ingest(cut);

    expect(metadata).toEqual({ format: 'heif', width: 1200, height: 900 });
    expect(variants).toBeUndefined();
    expect(error).toMatch(/^The HEIC photo could not be decoded: .*Unexpected end of file/);
    await expect(images.transform(cut, 'avatar')).rejects.toThrow('HTTP 422');
  });

  it('refuses a HEIC photo that says it is too large, and does not trust one that says it is smaller than it is', async () => {
    await expect(images.ingest(await claiming(30_000, 30_000))).rejects.toThrow('HTTP 422');
    const { variants, error } = await images.ingest(await claiming(64, 64));
    expect(variants).toBeUndefined();
    expect(error).toContain('exceeds the maximum image size');
  });

  it('still reads the formats that Sharp decodes itself', async () => {
    const png = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#d02020' } })
      .png()
      .toBuffer();
    const files = {
      jpeg: await sharp(png).jpeg({ quality: 95 }).toBuffer(),
      png,
      webp: await sharp(png).webp({ quality: 95 }).toBuffer(),
      heif: await sharp(png).avif({ quality: 80 }).toBuffer(),
    };

    for (const [format, photo] of Object.entries(files)) {
      const { metadata, variants } = await images.ingest(photo);
      expect(metadata).toEqual({ format, width: 320, height: 240 });
      await expectQuarters(variants?.preview.data, [RED, RED, RED, RED]);
      const avatar = await images.transform(photo, 'avatar');
      expect(avatar.info).toEqual({ width: 512, height: 512 });
    }
  });
});
