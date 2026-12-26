import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createApiShell } from 'src/api/app';
import { registerWorkerQueueMutationRoutes } from 'src/api/route-groups';
import { QueueName, UserRole } from 'src/enum';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const ADMIN = { ...TEST_API_USER, role: UserRole.Admin };
const counts = { active: 0, queued: 0, deferred: 0, ready: 0, failed: 0, total: 0 };
const allStatus = Object.fromEntries(
  Object.values(QueueName).map((queue) => [queue, { jobCounts: counts, queueStatus: { paused: false } }]),
);

describe('API job routes', () => {
  it('rejects non-admin users before touching job administration', async () => {
    const getAllJobStatus = vi.fn();
    const response = await createApiApp(
      newApiDependencies({ jobs: { getAllJobStatus }, users: newApiUsers() }),
    ).request('/jobs', { headers: apiAuthHeaders() });

    expect(response.status).toBe(403);
    expect(getAllJobStatus).not.toHaveBeenCalled();

    const invalidCommand = await createApiApp(
      newApiDependencies({ jobs: { getAllJobStatus }, users: newApiUsers() }),
    ).request('/jobs/not-a-queue', { method: 'PUT', body: 'not json', headers: apiAuthHeaders() });
    expect(invalidCommand.status).toBe(403);
  });

  it.each(['reprocess-failed-photos', 'make-medium-photos'])(
    'lets administrators and nobody else start %s',
    async (name) => {
      const create = vi.fn(() => Promise.resolve());
      const app = createApiApp(newApiDependencies({ jobs: { create }, users: newApiUsers() }));
      const request = (user = TEST_API_USER) =>
        app.request('/jobs', {
          method: 'POST',
          headers: { ...apiAuthHeaders(user), 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });

      await expect(request()).resolves.toMatchObject({ status: 403 });
      expect(create).not.toHaveBeenCalled();
      await expect(request(ADMIN)).resolves.toMatchObject({ status: 204 });
      expect(create).toHaveBeenCalledExactlyOnceWith(name);
    },
  );

  it('validates and delegates job administration for admins', async () => {
    const getAllJobStatus = vi.fn(() => Promise.resolve(allStatus as never));
    const getJobHistory = vi.fn(() => Promise.resolve({ jobs: [], total: 0 }));
    const create = vi.fn(() => Promise.resolve());
    const handleCommand = vi.fn(() => Promise.resolve({ jobCounts: counts, queueStatus: { paused: true } }));
    const app = createApiApp(
      newApiDependencies({
        jobs: { create, getAllJobStatus, getJobHistory, handleCommand },
        users: newApiUsers(),
      }),
    );
    const headers = { ...apiAuthHeaders(ADMIN), 'Content-Type': 'application/json' };

    await expect(app.request('/jobs', { headers })).resolves.toMatchObject({ status: 200 });
    await expect(app.request('/jobs/history?limit=10&offset=2', { headers })).resolves.toMatchObject({ status: 200 });
    expect(getJobHistory).toHaveBeenCalledWith(10, 2);

    const createResponse = await app.request('/jobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'reparse-failed-uploads' }),
    });
    expect(createResponse.status).toBe(204);
    expect(create).toHaveBeenCalledWith('reparse-failed-uploads');

    const command = await app.request(`/jobs/${QueueName.ActivityParsing}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ command: 'pause' }),
    });
    expect(command.status).toBe(200);
    expect(handleCommand).toHaveBeenCalledWith(QueueName.ActivityParsing, 'pause');
  });

  it('lets the Worker expose enqueueing without exposing queue administration', async () => {
    const create = vi.fn(() => Promise.resolve());
    const app = createApiShell(newApiDependencies({ users: newApiUsers() }).sessions);
    registerWorkerQueueMutationRoutes(app, { jobs: { create } });
    const headers = { ...apiAuthHeaders(ADMIN), 'Content-Type': 'application/json' };

    const createResponse = await app.request('/jobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'reparse-failed-uploads' }),
    });
    expect(createResponse.status).toBe(204);
    expect(create).toHaveBeenCalledWith('reparse-failed-uploads');

    const commandResponse = await app.request(`/jobs/${QueueName.ActivityParsing}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ command: 'pause' }),
    });
    expect(commandResponse.status).toBe(404);
  });
});
