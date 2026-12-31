import { glob, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ignoredDirectories = ["build", "dist", "node_modules"];

// The source must be valid JSON.
const duplicateKeys = (source) => {
  const duplicates = [];
  const parents = [];
  let path = "$";
  for (const match of source.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\]]/g)) {
    const [token, string, isKey] = match;
    if (token === "{" || token === "[") {
      parents.push({ path, keys: new Set() });
    } else if (token === "}" || token === "]") {
      parents.pop();
      path = parents.at(-1)?.path;
    } else if (isKey) {
      const parent = parents.at(-1);
      const key = JSON.parse(string);
      path = `${parent.path}.${key}`;
      if (parent.keys.has(key))
        duplicates.push({
          path,
          line: source.slice(0, match.index).split("\n").length,
        });
      parent.keys.add(key);
    }
  }
  return duplicates;
};

for await (const file of glob("**/*.json", {
  cwd: root,
  exclude: ignoredDirectories.map((name) => `**/${name}`),
})) {
  const source = await readFile(join(root, file), "utf8");
  try {
    JSON.parse(source);
    for (const { path, line } of duplicateKeys(source)) {
      console.error(`${file}:${line}: duplicate JSON key ${path}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`${file}: invalid JSON: ${error.message}`);
    process.exitCode = 1;
  }
}
