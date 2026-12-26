import { glob, readdir, readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const directory = join(root, "i18n");
const source = JSON.parse(await readFile(join(directory, "en.json"), "utf8"));
const sourceKeys = new Set(Object.keys(source));

const placeholders = (value) =>
  [...value.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)[^}]*\}/g)]
    .map((match) => match[1])
    .sort();

for (const file of await readdir(directory)) {
  if (extname(file) !== ".json" || file === "en.json") continue;

  const locale = JSON.parse(await readFile(join(directory, file), "utf8"));
  const localeKeys = Object.keys(locale);
  const unknownKeys = localeKeys.filter((key) => !sourceKeys.has(key));
  const missingKeys = [...sourceKeys].filter((key) => !(key in locale));
  const invalidPlaceholders = [...sourceKeys].filter(
    (key) =>
      key in locale &&
      JSON.stringify(placeholders(source[key])) !==
        JSON.stringify(placeholders(locale[key])),
  );

  if (unknownKeys.length || missingKeys.length || invalidPlaceholders.length) {
    console.error(`${file}: translation catalog is out of sync`);
    if (unknownKeys.length)
      console.error(`  unknown keys: ${unknownKeys.join(", ")}`);
    if (missingKeys.length)
      console.error(`  missing keys: ${missingKeys.join(", ")}`);
    if (invalidPlaceholders.length)
      console.error(
        `  placeholder mismatch: ${invalidPlaceholders.join(", ")}`,
      );
    process.exitCode = 1;
  }
}

const platforms = [
  {
    files: ["android/app/src/main/java/**/*.kt"],
    key: /(?:\btr|\.tr)\(\s*"([a-zA-Z0-9_]+)"/g,
    hardcoded: /(?:Text|contentDescription)\s*\(?(?:\s*=\s*)?"/,
    kind: "Compose",
  },
  {
    files: ["ios/Kondis/**/*.swift", "ios/KondisCore/Sources/**/*.swift"],
    // tr("key"), error.toActionError("key") and ActionError(key: "key") all name catalog keys.
    key: /(?:\btr|toActionError|ActionError\(key:)\(?\s*"([a-zA-Z0-9_]+)"/g,
    // SwiftUI treats a string literal in these as a localization key, which bypasses the shared catalog.
    hardcoded:
      /\b(?:Text|Button|Label|Toggle|TextField|SecureField|Section|navigationTitle|accessibilityLabel)\(\s*"[^"]/,
    kind: "SwiftUI",
  },
  {
    // The type check of the web app knows the keys.
    files: ["web/src/**/*.svelte"],
    hardcoded:
      />\s*[A-Za-z][^<{]*<\/?[A-Za-z]|\b(?:aria-label|placeholder|title)\s*=\s*["'][^"']+["']/,
    kind: "web",
  },
];

for (const { files, key: keyPattern, hardcoded, kind } of platforms) {
  for await (const file of glob(files, { cwd: root })) {
    const text = await readFile(join(root, file), "utf8");
    const report = (line, problem) => {
      console.error(`${file}:${line}: ${problem}`);
      process.exitCode = 1;
    };
    for (const { 1: key, index } of keyPattern
      ? text.matchAll(keyPattern)
      : []) {
      if (!sourceKeys.has(key))
        report(
          text.slice(0, index).split("\n").length,
          `unknown translation key: ${key}`,
        );
    }
    for (const [index, line] of text.split("\n").entries()) {
      if (hardcoded.test(line))
        report(index + 1, `hardcoded user-visible ${kind} string`);
    }
  }
}
