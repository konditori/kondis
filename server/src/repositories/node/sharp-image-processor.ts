import sharp from 'sharp';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { IMAGE_PREVIEW_SIZE, IMAGE_THUMBNAIL_SIZE } from 'src/constants';
import type { ImageProcessor } from 'src/contracts/image-processor';

export const sharpImageProcessor: ImageProcessor = {
  metadata(input) {
    return sharp(input, { limitInputPixels: UPLOAD_LIMITS.imagePixels }).metadata();
  },
  transform(input, variant) {
    const image = sharp(input, { limitInputPixels: UPLOAD_LIMITS.imagePixels }).rotate();
    if (variant === 'avatar') {
      return image.resize(512, 512, { fit: 'cover' }).webp({ quality: 86 }).toBuffer({ resolveWithObject: true });
    }
    const size = variant === 'preview' ? IMAGE_PREVIEW_SIZE : IMAGE_THUMBNAIL_SIZE;
    image.resize(size, size, { fit: 'inside', withoutEnlargement: true });
    return (variant === 'preview' ? image.jpeg({ quality: 80 }) : image.webp({ quality: 80 })).toBuffer({
      resolveWithObject: true,
    });
  },
};
