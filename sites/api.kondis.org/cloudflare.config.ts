import { defineConfig } from "cf/config";
import { staticSite } from "../cloudflare-site.ts";

export default defineConfig(
  staticSite("kondis-api-reference", "api.kondis.org"),
);
