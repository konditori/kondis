export const ACTIVITY_FILE_EXTENSIONS = new Set(['.fit', '.tcx', '.gpx']);
export const IMAGE_FILE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif']);
export const VIDEO_FILE_EXTENSIONS = new Set(['.mp4', '.mov', '.avi', '.m4v', '.webm']);

/**
The text fields POST /upload/activity accepts next to its file.
*/
export const ACTIVITY_UPLOAD_FIELDS = ['externalId', 'name', 'description', 'sport', 'source'] as const;
export type ActivityUploadField = (typeof ACTIVITY_UPLOAD_FIELDS)[number];
