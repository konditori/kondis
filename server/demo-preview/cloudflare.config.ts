import { bindings, defineConfig, exports } from 'cf/config';

// Previews can bind only Durable Object classes that a production deploy has
// registered, so production deploys a stub with the same exports. It serves
// nothing: workers.dev is off and every request gets a 404.
const durableObjects = {
  DemoLiveTracker: exports.durableObject({ storage: 'sqlite' }),
  RealtimeDurableObject: exports.durableObject({ storage: 'sqlite' }),
  DemoDatabaseState: exports.durableObject({ storage: 'sqlite' }),
};

const worker = {
  name: 'kondis-demo-preview',
  compatibilityDate: '2026-09-04',
  compatibilityFlags: ['nodejs_compat'],
  workersDev: false,
  previewUrls: true,
} as const;

export default defineConfig(({ isPreview }) => {
  if (!isPreview) {
    return {
      worker: {
        ...worker,
        entrypoint: './production.ts',
        exports: { DemoApi: exports.worker(), ...durableObjects },
      },
    };
  }

  const hyperdriveId = process.env.KONDIS_HYPERDRIVE_ID;
  const hostname = process.env.KONDIS_DEMO_PREVIEW_HOSTNAME;
  if (!hyperdriveId || !/^[a-f0-9]{32}$/i.test(hyperdriveId) || !hostname) {
    throw new Error('KONDIS_HYPERDRIVE_ID and KONDIS_DEMO_PREVIEW_HOSTNAME are required');
  }
  return {
    worker: {
      ...worker,
      entrypoint: './worker.ts',
      cache: { enabled: false },
      observability: { enabled: true },
      assets: { runWorkerFirst: true },
      env: {
        ASSETS_BINDING: bindings.assets(),
        KONDIS_DEMO_MODE: bindings.text('true'),
        KONDIS_DEMO_PREVIEW_HOSTNAME: bindings.text(hostname),
        KONDIS_DEMO_MEDIA_BASE_URL: bindings.text('/demo-media/v1'),
        HYPERDRIVE: bindings.hyperdrive({ id: hyperdriveId }),
        DEMO_LIVE_TRACKER: bindings.durableObject({ worker: 'kondis-demo-preview', exportName: 'DemoLiveTracker' }),
        REALTIME: bindings.durableObject({ worker: 'kondis-demo-preview', exportName: 'RealtimeDurableObject' }),
        DEMO_DATABASE_STATE: bindings.durableObject({ worker: 'kondis-demo-preview', exportName: 'DemoDatabaseState' }),
      },
      exports: { DemoApi: exports.worker(), ...durableObjects },
    },
  };
});
