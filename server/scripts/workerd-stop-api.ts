import type { ExecutionContext } from 'hono';

import entrypoint from 'src/cloudflare/entrypoint';
import type { WorkerBindings } from 'src/composition.worker';
import { realtimeNamespace } from 'src/repositories/cloudflare/durable-object-realtime.repository';

/*
The server's own entry point for workerd-stop.spec.ts, with two paths that need no database: a realtime connection and
a slow request.
*/

export { JobRunner, RealtimeDurableObject, RealtimeProxy } from 'src/cloudflare/entrypoint';

const TAKES_MS = 1500;

export default {
  async fetch(request: Request, env: WorkerBindings, context: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/events') {
      const connection = `sessionId=session&userId=user&sessionExpiresAt=${Date.now() + 60_000}`;
      const realtime = realtimeNamespace(env)!;
      return realtime
        .get(realtime.idFromName('global'))
        .fetch(new Request(`https://realtime.internal/connect?${connection}`, request));
    }
    if (pathname === '/slow') {
      await new Promise((resolve) => setTimeout(resolve, TAKES_MS));
      return new Response('api answers');
    }
    return entrypoint.fetch(request, env, context);
  },
};
