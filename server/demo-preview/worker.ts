import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ExecutionContext } from 'hono';
import web from '../../web/.svelte-kit/cloudflare/worker/index.js';
import api, { DemoLiveTracker as LiveTracker, type WorkerEnv } from '../src/cloudflare/entrypoint';
import {
  createDemoDatabaseGate,
  demoDatabaseUnavailableResponse,
  probeDemoDatabase,
} from '../src/demo/database-readiness';
import { handleDemoDatabaseControl, type DemoDatabaseStateNamespaceBinding } from '../src/demo/database-state';

export { RealtimeDurableObject } from '../src/cloudflare/entrypoint';
export { DemoDatabaseState } from '../src/demo/database-state';

type PreviewExports = {
  DemoApi: { fetch(request: Request): Promise<Response> };
  DemoLiveTracker: NonNullable<WorkerEnv['DEMO_LIVE_TRACKER']>;
  RealtimeDurableObject: NonNullable<WorkerEnv['REALTIME']>;
  DemoDatabaseState: DemoDatabaseStateNamespaceBinding;
};

// Durable Object bindings name the Worker that defines the class, so they resolve
// to the production deployment, which is a stub. `ctx.exports` resolves to this
// Preview's own namespaces instead.
const withPreviewNamespaces = <TEnv extends WorkerEnv>(env: TEnv, ctx: ExecutionContext) => {
  const { exports } = ctx as ExecutionContext & { exports: PreviewExports };
  return {
    ...env,
    DEMO_LIVE_TRACKER: exports.DemoLiveTracker,
    REALTIME: exports.RealtimeDurableObject,
    DEMO_DATABASE_STATE: exports.DemoDatabaseState,
  };
};

export class DemoApi extends WorkerEntrypoint<WorkerEnv> {
  fetch(request: Request) {
    return api.fetch(request, withPreviewNamespaces(this.env, this.ctx), this.ctx);
  }
}

type TrackerState = ConstructorParameters<typeof LiveTracker>[0] & {
  exports: Pick<PreviewExports, 'DemoApi'>;
};

type PreviewEnv = WorkerEnv & {
  ASSETS: { fetch(request: Request | URL): Promise<Response> };
  KONDIS_DEMO_PREVIEW_HOSTNAME: string;
  KONDIS_DEMO_DATABASE_CONTROL: boolean;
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

// GitHub Actions recreates and seeds the database while this Preview may already
// be deployed, so serve a waiting page until seeding has finished.
let databaseGate: ReturnType<typeof createDemoDatabaseGate> | undefined;

export default {
  async fetch(request: Request, previewEnv: PreviewEnv, ctx: ExecutionContext) {
    const env = withPreviewNamespaces(previewEnv, ctx);
    // Cloudflare Access protects the stable hostname. Deployment-specific aliases
    // must not serve app data or assets outside that Access application.
    if (new URL(request.url).hostname !== env.KONDIS_DEMO_PREVIEW_HOSTNAME) {
      return new Response('Not Found', { status: 404 });
    }
    if (env.KONDIS_DEMO_DATABASE_CONTROL) {
      const control = await handleDemoDatabaseControl(request, env.DEMO_DATABASE_STATE);
      if (control) return control;
    }
    databaseGate ??= createDemoDatabaseGate({
      slot: 'primary',
      probe: () => (env.HYPERDRIVE ? probeDemoDatabase(env.HYPERDRIVE.connectionString) : Promise.resolve(false)),
      state: env.DEMO_DATABASE_STATE,
    });
    const readiness = await databaseGate();
    if (!readiness.ready) {
      return demoDatabaseUnavailableResponse(request, readiness);
    }
    return web.fetch(request, {
      // adapter-cloudflare compiles the binding name from web/wrangler.jsonc into its Worker.
      ASSETS: env.ASSETS,
      KONDIS_DEMO_MODE: env.KONDIS_DEMO_MODE,
      KONDIS_API: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => api.fetch(new Request(input, init), env, ctx),
      },
    });
  },
};
