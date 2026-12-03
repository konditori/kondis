import { bindings, defineConfig, exports } from 'cf/config';

const durableObjects = {
  DemoLiveTracker: exports.durableObject({ storage: 'sqlite' }),
  RealtimeDurableObject: exports.durableObject({ storage: 'sqlite' }),
  DemoDatabaseState: exports.durableObject({ storage: 'sqlite' }),
};

const worker = {
  name: 'kondis-demo',
  compatibilityDate: '2026-09-04',
  compatibilityFlags: ['nodejs_compat'],
  workersDev: false,
  previewUrls: true,
} as const;

export default defineConfig(({ isPreview }) => {
  const hyperdriveId = process.env.KONDIS_HYPERDRIVE_ID;
  const hostname = isPreview ? process.env.KONDIS_DEMO_PREVIEW_HOSTNAME : 'demo.kondis.org';
  if (!hyperdriveId || !/^[a-f0-9]{32}$/i.test(hyperdriveId) || !hostname) {
    throw new Error('KONDIS_HYPERDRIVE_ID and KONDIS_DEMO_PREVIEW_HOSTNAME are required');
  }
  return {
    worker: {
      ...worker,
      entrypoint: './worker.ts',
      ...(isPreview ? {} : { domains: [hostname] }),
      cache: { enabled: false },
      observability: { enabled: true },
      assets: { runWorkerFirst: true },
      env: {
        ASSETS: bindings.assets(),
        KONDIS_DEMO_MODE: bindings.text('true'),
        KONDIS_DEMO_PREVIEW_HOSTNAME: bindings.text(hostname),
        KONDIS_DEMO_DATABASE_CONTROL: bindings.json(isPreview),
        KONDIS_DEMO_MEDIA_BASE_URL: bindings.text('/demo-media/v1'),
        HYPERDRIVE: bindings.hyperdrive({ id: hyperdriveId }),
      },
      exports: { DemoApi: exports.worker(), ...durableObjects },
    },
  };
});
