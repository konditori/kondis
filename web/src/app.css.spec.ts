import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

const source = import.meta.dirname;
const kumo = resolve(source, "../node_modules/kumo-svelte/dist");

/** Every Kumo component folder that ends up in the app, through any number of imports. */
function usedComponents() {
  const used = new Set<string>();
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const [folder, component] = file.slice(kumo.length + 1).split("/");
    if (folder === "components") used.add(component);
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(
      /(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g,
    )) {
      // vite.config.ts explains the "../../../../dist/" imports.
      const path = /^(\.\.\/)+dist\//.test(specifier)
        ? resolve(kumo, "..", specifier.replace(/^(\.\.\/)+/, ""))
        : resolve(dirname(file), specifier);
      const target = [path, `${path}.js`, resolve(path, "index.js")].find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
      );
      if (!target) throw new Error(`${file} imports a missing ${specifier}`);
      visit(target);
    }
  };
  for (const file of readdirSync(source, { recursive: true }).map(String)) {
    if (!/\.(svelte|ts)$/.test(file) || file.endsWith(".spec.ts")) continue;
    for (const [, component] of readFileSync(
      resolve(source, file),
      "utf8",
    ).matchAll(/["']kumo-svelte\/components\/([\w-]+)["']/g)) {
      visit(resolve(kumo, "components", component, "index.js"));
    }
  }
  return [...used].sort();
}

it("scans the classes of every Kumo component the app uses", () => {
  const css = readFileSync(resolve(source, "app.css"), "utf8");
  const listed = /kumo-svelte\/dist\/components\/\{([^}]+)\}/.exec(css);
  expect(listed?.[1].split(",").sort()).toEqual(usedComponents());
});
