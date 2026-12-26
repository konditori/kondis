import { setTimeout as delay } from 'node:timers/promises';
import type { GenericContainer } from 'testcontainers';

/**
Building an image downloads from several servers, so one failed request is not the end of it.
*/
export const buildImage = async (build: () => Promise<GenericContainer>, attempts = 3): Promise<GenericContainer> => {
  try {
    return await build();
  } catch (error) {
    if (attempts === 1) {
      throw error;
    }
    console.warn('The image did not build; trying again in 10 seconds. DEBUG=testcontainers:build shows why.', error);
    await delay(10_000);
    return buildImage(build, attempts - 1);
  }
};
