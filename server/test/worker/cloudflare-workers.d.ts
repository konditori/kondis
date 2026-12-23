declare module 'cloudflare:workers' {
  export const env: {
    // Only in tests; vitest.config.worker.ts adds it.
    TEST_BUCKET: import('src/repositories/cloudflare/r2-storage.repository').R2BucketBinding;
  };
  export const exports: {
    default: {
      fetch(request: Request): Response | Promise<Response>;
    };
  };
}
