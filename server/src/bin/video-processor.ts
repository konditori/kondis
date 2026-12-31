import { serve } from '@hono/node-server';

import { createLocalVideoProcessor } from 'src/repositories/node/local-video-processor';
import { createVideoProcessorApp } from 'src/repositories/node/video-processor-app';

/*
The private video helper of the self-hosted server: ffmpeg behind HTTP, with no database credentials and no access
to stored files. The server streams a video to it, asks how the conversion is going, and streams back what it made.
*/

const processor = createLocalVideoProcessor();

const server = serve({
  fetch: createVideoProcessorApp(processor).fetch,
  hostname: process.env.KONDIS_VIDEO_PROCESSOR_HOST ?? '127.0.0.1',
  port: Number(process.env.KONDIS_VIDEO_PROCESSOR_PORT ?? '2296'),
});
const stop = () => {
  processor.close();
  server.close();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
