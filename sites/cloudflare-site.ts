// The Worker of a static site: its files, served from its own domain.
export const staticSite = (name: string, domain: string) => ({
  worker: {
    name,
    compatibilityDate: "2026-08-24",
    workersDev: false,
    previewUrls: true,
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: false,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
        invocationLogs: true,
      },
      traces: {
        enabled: true,
        persist: true,
        headSamplingRate: 1,
      },
    },
    assets: {
      notFoundHandling: "404-page" as const,
    },
    domains: [domain],
  },
});
