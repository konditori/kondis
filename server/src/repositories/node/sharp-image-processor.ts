import sharp, { type Metadata } from 'sharp';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { IMAGE_MEDIUM_SIZE, IMAGE_PREVIEW_SIZE, IMAGE_THUMBNAIL_SIZE } from 'src/constants';
import type { ImageProcessor, ImageVariant } from 'src/contracts/image-processor';
import { decodeHeic, isHeic, mayBeHeic } from 'src/repositories/node/heic-decoder';
import { isSupportedImage } from 'src/utils/image-ingest';

// Fails for an image with more pixels than allowed, so nothing decodes one before this has read its size.
const readMetadata = (input: Buffer): Promise<Metadata> =>
  sharp(input, { limitInputPixels: UPLOAD_LIMITS.imagePixels }).metadata();

// `input` as sharp can read all of it. Only a HEIC photo has to be decoded first.
const readable = async (input: Buffer, metadata: Metadata): Promise<Buffer> =>
  isHeic(metadata) ? decodeHeic(input, metadata) : input;

const resize = (input: Buffer, variant: ImageVariant) => {
  const image = sharp(input, { limitInputPixels: UPLOAD_LIMITS.imagePixels }).rotate();
  if (variant === 'avatar' || variant === 'avatar-small') {
    const side = variant === 'avatar' ? 512 : 256;
    return image.resize(side, side, { fit: 'cover' }).webp({ quality: 86 }).toBuffer({ resolveWithObject: true });
  }
  if (variant === 'medium') {
    image.resize(IMAGE_MEDIUM_SIZE, IMAGE_MEDIUM_SIZE, { fit: 'inside', withoutEnlargement: true });
    // Less effort than Sharp's own 4 takes a third less time and makes the file 2% larger.
    return image.webp({ quality: 75, effort: 2 }).toBuffer({ resolveWithObject: true });
  }
  const size = variant === 'preview' ? IMAGE_PREVIEW_SIZE : IMAGE_THUMBNAIL_SIZE;
  image.resize(size, size, { fit: 'inside', withoutEnlargement: true });
  return (variant === 'preview' ? image.jpeg({ quality: 80 }) : image.webp({ quality: 80 })).toBuffer({
    resolveWithObject: true,
  });
};

export const sharpImageProcessor: ImageProcessor = {
  metadata: readMetadata,
  async transform(input, variant) {
    return resize(mayBeHeic(input) ? await readable(input, await readMetadata(input)) : input, variant);
  },
  async ingest(input) {
    const original = await readMetadata(input);
    const { format, width, height } = original;
    const metadata = { format, width, height };
    if (!isSupportedImage(metadata)) {
      return { metadata };
    }
    try {
      const photo = await readable(input, original);
      const [preview, thumbnail] = await Promise.all([resize(photo, 'preview'), resize(photo, 'thumbnail')]);
      return { metadata, variants: { preview, thumbnail } };
    } catch (error) {
      // The photo is still worth keeping: a later version of the library may be able to read all of it.
      return { metadata, error: error instanceof Error ? error.message : String(error) };
    }
  },
};
