import type { LiveActivityDtoOutput } from '@kondis/sdk';
import type { Page } from '@playwright/test';
import { expect, headers } from './fixtures';

export const startRecording = async (page: Page) => {
  const created = await page.request.post('/api/v1/live-activities', {
    headers,
    data: { clientSessionId: crypto.randomUUID(), sport: 'run', startedAt: new Date().toISOString() },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as LiveActivityDtoOutput;
  return id;
};

export const discardRecording = async (page: Page, id: string) => {
  const response = await page.request.delete(`/api/v1/live-activities/${id}`, { headers });
  expect(response.status()).toBe(204);
};

/**
Adds the points numbered `from` up to and including `to`: one a second, 10 metres apart.
*/
export const addPoints = async (page: Page, id: string, from: number, to: number) => {
  const response = await page.request.post(`/api/v1/live-activities/${id}/points`, {
    headers,
    data: {
      elapsedSeconds: to,
      distanceMeters: to * 10,
      points: Array.from({ length: to - from + 1 }, (_, index) => ({
        sequence: from + index,
        recordedAt: new Date().toISOString(),
        latitude: 57.7 + (from + index) / 10_000,
        longitude: 11.9,
        accuracyMeters: 5,
      })),
    },
  });
  expect(response.status()).toBe(201);
};

export const setState = async (page: Page, id: string, status: 'paused' | 'recording' | 'ended') => {
  const response = await page.request.patch(`/api/v1/live-activities/${id}`, {
    headers,
    data: { status, elapsedSeconds: 10, distanceMeters: 100 },
  });
  expect(response.status()).toBe(200);
};

/**
Shares the recording, and resolves to the token in its link.
*/
export const shareRecording = async (page: Page, id: string) => {
  const share = await page.request.post(`/api/v1/live-activities/${id}/share`, { headers });
  const { token } = (await share.json()) as { token: string };
  return token;
};
