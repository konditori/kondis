import {
  UnsupportedVideoError,
  type VideoOutputPart,
  type VideoProbe,
  type VideoProcessor,
  type VideoTask,
} from 'src/contracts/video-processor';

export type VideoProcessorBinding = { fetch: (request: Request) => Promise<Response> };

// The size of a video sent to the helper, which streams it without a Content-Length.
export const VIDEO_SIZE_HEADER = 'x-video-size';
// Set for a video of an import.
export const VIDEO_IMPORTED_HEADER = 'x-video-imported';

const ORIGIN = 'https://videos.internal';

const failed = async (response: Response, what: string): Promise<never> => {
  await response.body?.cancel();
  throw new Error(`The video processor answered HTTP ${response.status} to ${what}`);
};

const path = (id: string) => `/videos/${encodeURIComponent(id)}`;

/**
The video helper of the self-hosted server, reached over its service binding (src/bin/video-processor.ts).
*/
export const createWorkerVideoProcessor = (binding: VideoProcessorBinding): VideoProcessor => {
  const send = (path: string, init?: RequestInit) => binding.fetch(new Request(`${ORIGIN}${path}`, init));
  return {
    async submit(id, source, size, imported) {
      const response = await send(path(id), {
        method: 'PUT',
        body: source,
        headers: {
          [VIDEO_SIZE_HEADER]: String(size),
          ...(imported && { [VIDEO_IMPORTED_HEADER]: 'true' }),
          'content-type': 'application/octet-stream',
        },
        // Node's fetch streams a request body only when told so; workerd ignores this.
        duplex: 'half',
      } as RequestInit);
      if (response.status === 422) {
        const { error } = (await response.json().catch(() => ({}))) as { error?: string };
        throw new UnsupportedVideoError(error || 'The video processor will not convert this video');
      }
      if (!response.ok) {
        return failed(response, 'a new video');
      }
      return (await response.json()) as VideoProbe;
    },
    async status(id) {
      const response = await send(path(id));
      if (response.status === 404) {
        await response.body?.cancel();
        return;
      }
      if (!response.ok) {
        return failed(response, 'a status request');
      }
      return (await response.json()) as VideoTask;
    },
    async output(id, part: VideoOutputPart) {
      const response = await send(`${path(id)}/${part}`);
      const size = Number(response.headers.get('content-length'));
      if (!response.ok || !response.body || !Number.isSafeInteger(size)) {
        return failed(response, `a request for its ${part}`);
      }
      return { stream: response.body, size };
    },
    async remove(id) {
      const response = await send(path(id), { method: 'DELETE' });
      await response.body?.cancel();
      if (!response.ok && response.status !== 404) {
        throw new Error(`The video processor answered HTTP ${response.status} to a delete`);
      }
    },
  };
};
