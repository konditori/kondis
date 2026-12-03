import { WorkerEntrypoint } from 'cloudflare:workers';
import web from '../../web/.svelte-kit/cloudflare/worker/index.js';
import api, { DemoLiveTracker as LiveTracker, type WorkerEnv } from '../src/cloudflare/entrypoint';

export { RealtimeDurableObject } from '../src/cloudflare/entrypoint';

export class DemoApi extends WorkerEntrypoint<WorkerEnv> {
  fetch(request: Request) {
    return api.fetch(request, this.env, this.ctx);
  }
}

type TrackerState = ConstructorParameters<typeof LiveTracker>[0] & {
  exports: { DemoApi: { fetch(request: Request): Promise<Response> } };
};

type PreviewEnv = WorkerEnv & {
  ASSETS_BINDING: { fetch(request: Request | URL): Promise<Response> };
  KONDIS_DEMO_PREVIEW_HOSTNAME: string;
};

export class DemoLiveTracker extends LiveTracker {
  constructor(state: TrackerState) {
    // Loopback stays inside this Preview, including when invoked by an alarm.
    super(state, {
      DEMO_LIVE_INGESTION: {
        fetch: (input, init) => state.exports.DemoApi.fetch(new Request(input, init)),
      },
    });
  }
}

export default {
  fetch(request: Request, env: PreviewEnv, ctx: ExecutionContext) {
    // Cloudflare Access protects the stable hostname. Deployment-specific aliases
    // must not serve app data or assets outside that Access application.
    if (new URL(request.url).hostname !== env.KONDIS_DEMO_PREVIEW_HOSTNAME) {
      return new Response('Not Found', { status: 404 });
    }
    return web.fetch(request, {
      ASSETS_BINDING: env.ASSETS_BINDING,
      KONDIS_DEMO_MODE: env.KONDIS_DEMO_MODE,
      KONDIS_API: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => api.fetch(new Request(input, init), env, ctx),
      },
    });
  },
};
