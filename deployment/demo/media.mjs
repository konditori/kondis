import { cp, mkdir, rm } from "node:fs/promises";

const source = new URL("../../test/test-assets/demo/v1/", import.meta.url);
const target = new URL("../../web/static/demo-media/v1/", import.meta.url);

export async function stageDemoMedia() {
  await cleanStagedDemoMedia();
  await mkdir(new URL("../", target), { recursive: true });
  try {
    await cp(source, target, {
      recursive: true,
      filter: (path) => !path.endsWith(".DS_Store"),
    });
  } catch (error) {
    throw new Error(
      "Could not stage demo media. Initialize the test-assets submodule with git submodule update --init --recursive.",
      { cause: error },
    );
  }
}

export async function cleanStagedDemoMedia() {
  await rm(target, { recursive: true, force: true });
}
