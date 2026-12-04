import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const source = process.argv[2];
if (!source || !(await stat(source)).isDirectory()) {
  throw new Error('Provide the directory containing the existing media files');
}
const state = resolve(process.env.KONDIS_WORKERD_DATA_DIR ?? resolve(import.meta.dirname, 'data'));
await mkdir(state, { recursive: true });

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const binary = process.env.KONDIS_WORKERD_BIN ?? require.resolve('workerd/bin/workerd');
const scratch = await mkdtemp(join(tmpdir(), 'kondis-import-'));
const configPath = join(scratch, 'config.capnp');
const config = `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  sockets = [(name = "import", address = "127.0.0.1:0", http = (), service = "objects")],
  services = [
    (name = "state", disk = (path = ${JSON.stringify(state)}, writable = true)),
    (name = "objects", bucket = (path = "objects", localDisk = "state")),
  ],
);
`;
await writeFile(configPath, config);
const worker = spawn(binary, ['serve', '--experimental', configPath, '--control-fd', '1'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const exit = new Promise((resolveExit) => worker.once('close', resolveExit));
const stop = () => worker.kill();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

async function* files(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const key = prefix + entry.name;
    if (entry.isDirectory()) yield* files(path, key + '/');
    if (entry.isFile()) yield { path, key };
  }
}

async function hash(stream) {
  const digest = createHash('sha256');
  for await (const chunk of stream) digest.update(chunk);
  return digest.digest('hex');
}

try {
  const lines = createInterface({ input: worker.stdout });
  const result = await lines[Symbol.asyncIterator]().next();
  lines.close();
  if (result.done) throw new Error('workerd could not start the media import listener');
  const { port } = JSON.parse(result.value);
  let copied = 0;
  let existing = 0;
  for await (const { path, key } of files(resolve(source))) {
    const url = `http://127.0.0.1:${port}/kondis/${key.split('/').map(encodeURIComponent).join('/')}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'if-none-match': '*', 'content-length': String((await stat(path)).size) },
      body: createReadStream(path),
      duplex: 'half',
    });
    await response.body?.cancel();
    if (response.status === 412) {
      const current = await fetch(url);
      if (!current.ok || !current.body || (await hash(current.body)) !== (await hash(createReadStream(path)))) {
        throw new Error(`The destination already contains different bytes for ${key}`);
      }
      existing++;
    } else if (response.ok) {
      copied++;
    } else {
      throw new Error(`Import failed for ${key} (HTTP ${response.status})`);
    }
  }
  console.log(`Imported ${copied} files. ${existing} files were already present and identical.`);
} finally {
  stop();
  await exit;
  await rm(scratch, { recursive: true });
}
