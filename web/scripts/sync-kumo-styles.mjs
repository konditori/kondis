// Copies kumo-svelte's Tailwind source styles into the app so Kondis compiles
// Kumo and its own utilities in one Tailwind build. Run after upgrading
// kumo-svelte: node scripts/sync-kumo-styles.mjs
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(
  new URL("../node_modules/kumo-svelte/", import.meta.url),
);
const { version } = JSON.parse(
  await readFile(path.join(packageRoot, "package.json"), "utf8"),
);
const source = await readFile(
  path.join(packageRoot, "src/lib/styles.css"),
  "utf8",
);

// The app imports Tailwind once itself.
const tailwindImport = '@import "tailwindcss";\n';
// Kumo's documentation site styles: global letter-spacing, prose and heading
// overrides that would restyle Kondis pages.
const docsStart =
  "/* ==========================================================================\n   Kumo Docs Global Styles";
const docsEnd =
  "/* Static chart skeleton shimmer used by line and bar TimeseriesChart loaders. */";

for (const marker of [tailwindImport, docsStart, docsEnd]) {
  if (!source.includes(marker)) {
    throw new Error(
      `kumo-svelte ${version} changed its styles; update this script.`,
    );
  }
}

const trimmed =
  source.slice(0, source.indexOf(docsStart)).replace(tailwindImport, "") +
  source.slice(source.indexOf(docsEnd));

await writeFile(
  new URL("../src/lib/styles/kumo.css", import.meta.url),
  `/* Generated from kumo-svelte@${version} by scripts/sync-kumo-styles.mjs. Do not edit. */\n${trimmed}`,
);
console.log(`Synced Kumo styles from kumo-svelte@${version}`);
