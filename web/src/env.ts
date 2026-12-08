import { defineEnvVars } from "@sveltejs/kit/env";

export const variables = defineEnvVars({
  PUBLIC_KONDIS_VERSION: { public: true, schema: (input) => input },
  PUBLIC_KONDIS_COMMIT: { public: true, schema: (input) => input },
  PUBLIC_KONDIS_BRANCH: { public: true, schema: (input) => input },
  PUBLIC_KONDIS_BUILD_TYPE: { public: true, schema: (input) => input },
  KONDIS_API_URL: { schema: (input) => input },
  KONDIS_WEB_PROXY_SECRET: { schema: (input) => input },
  PUBLIC_KONDIS_EVENTS_URL: { public: true, schema: (input) => input },
});
