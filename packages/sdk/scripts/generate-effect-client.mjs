import { readFile, writeFile } from 'node:fs/promises';
import ts from 'typescript';

const source = new URL('../src/fetch-client.ts', import.meta.url);
const file = ts.createSourceFile(source.pathname, await readFile(source, 'utf8'), ts.ScriptTarget.Latest);
const operations = file.statements.filter(ts.isFunctionDeclaration);
const lines = [
  '// Generated from the OpenAPI fetch client by generate-effect-client.mjs.',
  "import * as api from './index.js';",
  "import { endpoint, endpointWithoutInput } from './request.js';",
  "export * from './index.js';",
  '',
];
for (const { name, parameters } of operations) {
  if (parameters.at(-1)?.name.getText(file) !== 'opts' || ![1, 2].includes(parameters.length)) {
    throw new Error(`Unexpected request signature for ${name.text}`);
  }
  const adapter = parameters.length === 1 ? 'endpointWithoutInput' : 'endpoint';
  lines.push(`export const ${name.text} = ${adapter}(api.${name.text});`);
}
await writeFile(new URL('../src/effect-client.ts', import.meta.url), lines.join('\n') + '\n');
