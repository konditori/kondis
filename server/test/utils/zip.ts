import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';

export type ZipContents = Record<string, string | Uint8Array>;

export const makeZip = async (
  files: ZipContents,
  options: { zip64?: boolean; level?: number } = {},
): Promise<Uint8Array> => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, ...options });
  for (const [name, contents] of Object.entries(files)) {
    await writer.add(name, typeof contents === 'string' ? new TextReader(contents) : new Uint8ArrayReader(contents));
  }
  return writer.close();
};

export const readZip = async (bytes: Uint8Array): Promise<Map<string, Uint8Array>> => {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkCrc32: true });
  const files = new Map<string, Uint8Array>();
  for (const entry of await reader.getEntries()) {
    if (!entry.directory) {
      files.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
    }
  }
  await reader.close();
  return files;
};
