import type { ActivityImage, ActivityImageFile } from 'src/db/schema';
import type { ActivityImageDto } from 'src/dtos/activity-image.dto';
import type { ActivityMediaVariant } from 'src/schema/tables/activity-image-file.table';

export const MEDIA_VARIANTS: readonly ActivityMediaVariant[] = ['original', 'thumbnail', 'preview', 'video'];

export const mediaFileUrl = (imageId: string, variant: ActivityMediaVariant): string =>
  `/api/v1/activity-images/${imageId}/${variant}`;

export type ActivityMedia = Pick<
  ActivityImage,
  'id' | 'kind' | 'caption' | 'sort_order' | 'width' | 'height' | 'duration_ms' | 'status' | 'progress' | 'error'
>;

/**
A photo or video as clients see it. `url` gives where a stored file is served; by default, the file route.
*/
export const toActivityMediaDto = (
  image: ActivityMedia,
  files: readonly Pick<ActivityImageFile, 'variant' | 'storage_path'>[],
  url: (file: Pick<ActivityImageFile, 'variant' | 'storage_path'>) => string = (file) =>
    mediaFileUrl(image.id, file.variant),
): ActivityImageDto => {
  const fileUrl = (variant: ActivityMediaVariant): string | null => {
    const file = files.find((candidate) => candidate.variant === variant);
    return file ? url(file) : null;
  };
  const video = image.kind === 'video';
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
