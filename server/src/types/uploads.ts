type UploadedFileBase = {
  originalname: string;
  size: number;
};

export type BufferedUploadedFileData = UploadedFileBase & { buffer: Buffer; path?: never };
export type DiskUploadedFileData = UploadedFileBase & { path: string; buffer?: never };
export type UploadedFileData = BufferedUploadedFileData | DiskUploadedFileData;

export type UploadStatus = 'pending' | 'parsed' | 'failed';

/**
What the ActivityUpload job did with a request: not yet run, a new upload, a byte-identical upload, or an error.
*/
export type UploadRequestState = 'queued' | 'accepted' | 'duplicate' | 'failed';

/**
The status a client sees for one activity upload request.
*/
export type ActivityUploadStatus = 'queued' | 'processing' | 'parsed' | 'failed' | 'duplicate';
