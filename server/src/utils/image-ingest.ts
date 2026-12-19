import { IMAGE_SUPPORTED_FORMATS } from 'src/constants';
import type { ImageMetadata, IngestedImage, TransformedImage } from 'src/contracts/image-processor';

// Whether an image is of a kind that is kept as a photo.
export const isSupportedImage = (metadata: Partial<ImageMetadata>): metadata is ImageMetadata & { format: string } =>
  IMAGE_SUPPORTED_FORMATS.has(metadata.format ?? '') && Boolean(metadata.width) && Boolean(metadata.height);

/*
An ingested image over HTTP: a header describes it, and the body is its preview followed by its thumbnail. The body
is empty for an image that has neither.
*/
export const IMAGE_INGEST_HEADER = 'x-image-ingest';

type Described = ImageMetadata & { bytes: number };
type Description = { metadata: ImageMetadata; preview?: Described; thumbnail?: Described; error?: string };

const describe = ({ data, info }: TransformedImage): Described => ({
  width: info.width,
  height: info.height,
  bytes: data.length,
});

export const encodeIngestedImage = ({
  metadata,
  variants,
  error,
}: IngestedImage): { header: string; body: Uint8Array<ArrayBuffer> } => {
  const description: Description = {
    metadata: { format: metadata.format, width: metadata.width, height: metadata.height },
    ...(variants && { preview: describe(variants.preview), thumbnail: describe(variants.thumbnail) }),
    // A header holds one line of plain characters.
    ...(error !== undefined && { error: error.replaceAll(/[^\u{20}-\u{7E}]+/gu, ' ').slice(0, 500) }),
  };
  const body = variants ? Buffer.concat([variants.preview.data, variants.thumbnail.data]) : Buffer.alloc(0);
  return { header: JSON.stringify(description), body: new Uint8Array(body) };
};

const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isDescribed = (value: unknown): value is Described =>
  typeof value === 'object' &&
  value !== null &&
  isSize((value as Described).width) &&
  isSize((value as Described).height) &&
  isSize((value as Described).bytes);

export const decodeIngestedImage = (header: string | null, body: Uint8Array): IngestedImage => {
  if (!header) {
    throw new Error('The image processor did not describe the image');
  }
  const { metadata, preview, thumbnail, error } = JSON.parse(header) as Partial<Description>;
  if (typeof metadata !== 'object' || metadata === null) {
    throw new Error('The image processor did not describe the image');
  }
  if (preview === undefined && thumbnail === undefined) {
    return { metadata, ...(typeof error === 'string' && { error }) };
  }
  if (!isDescribed(preview) || !isDescribed(thumbnail) || preview.bytes + thumbnail.bytes !== body.length) {
    throw new Error('The image processor described an image it did not send');
  }
  const part = (from: number, { width, height, bytes }: Described): TransformedImage => ({
    data: Buffer.from(body.buffer, body.byteOffset + from, bytes),
    info: { width, height },
  });
  return { metadata, variants: { preview: part(0, preview), thumbnail: part(preview.bytes, thumbnail) } };
};
