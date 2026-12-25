/*
How the server has a video converted. Converting takes far longer than a job may hold its queue, so it runs on its
own: the server hands a video over, asks now and then how it is going, and collects what was made once it is done.

A video is known by the id of its activity_image row. Handing one over again replaces what was there.
*/

export type VideoProbe = {
  durationMs: number;
  // As the video is shown, after any rotation it is stored with.
  width: number;
  height: number;
};

export type VideoOutputPart = 'video' | 'preview' | 'thumbnail';

export type VideoResult = VideoProbe & {
  // Whether the video was only repackaged because it already played everywhere.
  copied: boolean;
  parts: Record<VideoOutputPart, { bytes: number; width: number; height: number; mimeType: string }>;
};

export type VideoTask =
  | { state: 'queued' | 'running'; progress: number | null }
  | { state: 'failed'; error: string }
  | { state: 'done'; result: VideoResult };

export type VideoOutput = { stream: ReadableStream<Uint8Array>; size: number };

// A video the processor cannot read or will not convert. Handing it over again gives the same answer.
export class UnsupportedVideoError extends Error {}

export type VideoProcessor = {
  // Takes a video of `size` bytes and starts converting it. Fails with UnsupportedVideoError for one it will not take.
  // One of an import waits until no other video is waiting.
  submit(id: string, source: ReadableStream<Uint8Array>, size: number, imported?: boolean): Promise<VideoProbe>;
  // How the conversion is going, or undefined for a video the processor does not have.
  status(id: string): Promise<VideoTask | undefined>;
  output(id: string, part: VideoOutputPart): Promise<VideoOutput>;
  // Forgets a video and deletes what it made. A video it does not have is ignored.
  remove(id: string): Promise<void>;
};
