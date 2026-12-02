import {
  PUBLIC_KONDIS_VERSION,
  PUBLIC_KONDIS_COMMIT,
  PUBLIC_KONDIS_BRANCH,
  PUBLIC_KONDIS_BUILD_TYPE,
} from "$app/env/public";

import rootPackage from "../../../package.json";

const version = PUBLIC_KONDIS_VERSION?.trim() || rootPackage.version;
const commit = PUBLIC_KONDIS_COMMIT?.trim() || "";
const branch = PUBLIC_KONDIS_BRANCH?.trim() || "";
const buildType = PUBLIC_KONDIS_BUILD_TYPE?.trim() || "";

export const buildInfo = {
  version,
  commit,
  branch,
  buildType,
  revision: [branch, commit].filter(Boolean).join(" · "),
};
