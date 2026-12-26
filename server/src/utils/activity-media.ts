import { IMAGE_MEDIUM_PROCESSING_VERSION } from 'src/constants';
import type { ActivityImage, ActivityImageFile } from 'src/db/schema';
import type { ActivityImageDto } from 'src/dtos/activity-image.dto';
import type { ActivityMediaVariant } from 'src/schema/tables/activity-image-file.table';

/*
What clients can ask for. The medium size of a photo has no row in activity_image_file: the photo's processing version
says that it is there, and it is stored beside the preview.
*/
export type ServedMediaVariant = ActivityMediaVariant | 'medium';

export const MEDIA_VARIANTS: readonly ServedMediaVariant[] = ['original', 'thumbnail', 'medium', 'preview', 'video'];

export const MEDIUM_MIME_TYPE = 'image/webp';

export const mediumPathBeside = (previewPath: string): string => previewPath.replace(/[^/\\]+$/, 'medium.webp');

type StoredFile = Pick<ActivityImageFile, 'variant' | 'storage_path'>;

const mediumPath = (
  image: Pick<ActivityImage, 'processing_version'>,
  files: readonly StoredFile[],
): string | undefined => {
  const preview = files.find((file) => file.variant === 'preview');
  return preview && image.processing_version >= IMAGE_MEDIUM_PROCESSING_VERSION
    ? mediumPathBeside(preview.storage_path)
    : undefined;
};

// Where everything a photo or video has in storage is, for deleting it.
export const storedMediaPaths = (
  image: Pick<ActivityImage, 'processing_version'>,
  files: readonly StoredFile[],
): string[] => {
  const medium = mediumPath(image, files);
  return [...files.map((file) => file.storage_path), ...(medium === undefined ? [] : [medium])];
};

export const mediaFileUrl = (imageId: string, variant: ServedMediaVariant): string =>
  `/api/v1/activity-images/${imageId}/${variant}`;

export type ActivityMedia = Pick<
  ActivityImage,
  | 'id'
  | 'kind'
  | 'caption'
  | 'sort_order'
  | 'width'
  | 'height'
  | 'duration_ms'
  | 'status'
  | 'progress'
  | 'error'
  | 'processing_version'
>;

/**
A photo or video as clients see it. `url` gives where a stored file is served; by default, the file route.
*/
export const toActivityMediaDto = (
  image: ActivityMedia,
  files: readonly StoredFile[],
  url: (file: { variant: ServedMediaVariant; storage_path: string }) => string = (file) =>
    mediaFileUrl(image.id, file.variant),
): ActivityImageDto => {
  const fileUrl = (variant: ActivityMediaVariant): string | null => {
    const file = files.find((candidate) => candidate.variant === variant);
    return file ? url(file) : null;
  };
  const video = image.kind === 'video';
  const medium = mediumPath(image, files);
  return {
    id: image.id,
    kind: video ? 'video' : 'image',
    caption: image.caption,
    sortOrder: image.sort_order,
    width: image.width,
    height: image.height,
    durationMs: video ? image.duration_ms : null,
    status: image.status,
    progress: image.status === 'processing' ? image.progress : null,
    error: image.status === 'failed' && video ? image.error : null,
    thumbnail: fileUrl('thumbnail'),
    medium: medium === undefined ? null : url({ variant: 'medium', storage_path: medium }),
    preview: fileUrl('preview'),
    original: fileUrl('original'),
    video: video ? fileUrl('video') : null,
  };
};

// The kinds of video file accepted, by extension, and what each is served as.
export const VIDEO_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
};

export const fileExtension = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index === -1 ? '' : name.slice(index).toLowerCase();
};

// Where chunk `index` of a video upload is kept until the video is put together. Kept out of temporary/, whose
// cleanup goes by age alone.
export const videoChunkPath = (videoId: string, index: number): string =>
  `videos/${videoId}/${String(index).padStart(6, '0')}.part`;

export const videoChunkCount = (size: number, chunkSize: number): number => Math.ceil(size / chunkSize);

// The chunks a video upload may still have in storage. A ready video's were deleted when it was put together; one
// that failed on the way may have kept them.
export const uploadChunkPaths = (
  video: Pick<ActivityImage, 'id' | 'upload_size' | 'upload_chunk_size' | 'kind' | 'status'>,
) =>
  video.kind === 'video' && video.status !== 'ready' && video.upload_size && video.upload_chunk_size
    ? Array.from({ length: videoChunkCount(video.upload_size, video.upload_chunk_size) }, (_, index) =>
        videoChunkPath(video.id, index),
      )
    : [];
