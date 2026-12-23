/// <reference types="@cloudflare/vitest-plugin/types" />

import { OpenAPIHono } from '@hono/zod-openapi';
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { ApiEnv } from 'src/api/auth';
import { registerStrengthReadRoutes, type StrengthReadService } from 'src/api/routes/strength';
import { parseQueueBindingName } from 'src/cloudflare/entrypoint';
import { QueueName, UnitSystem, UserRole } from 'src/enum';
import { WorkerCryptoRepository } from 'src/repositories/cloudflare/worker-crypto.repository';

describe('Cloudflare Worker entrypoint', () => {
  const worker = exports.default;

  it.each(['/api/v1/ping', '/ping'])('serves the health boundary at %s inside workerd', async (path) => {
    const response = await worker.fetch(new Request(`https://kondis.example${path}`));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'pong' });
  });

  it('serves the active strength workout route inside workerd', async () => {
    const app = new OpenAPIHono<ApiEnv>();
    const user = {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'lifter@example.com',
      firstName: 'Test',
      lastName: 'Lifter',
      role: UserRole.User,
      avatarPath: null,
      unitSystem: UnitSystem.Metric,
    };
    app.use('*', async (context, next) => {
      context.set('user', user);
      await next();
    });
    registerStrengthReadRoutes(app, {
      getActive: (id) => {
        expect(id).toBe(user.id);
        return Promise.resolve({ active: null });
      },
    } as StrengthReadService);

    const response = await app.request('/strength/workouts/active');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ active: null });
  });

  it('maps deployed queue resource names back to domain queue names', () => {
    expect(parseQueueBindingName('kondis-api-pr42-background-task')).toEqual({
      deadLetter: false,
      name: QueueName.BackgroundTask,
    });
    expect(parseQueueBindingName('kondis-api-pr42-background-task-dlq')).toEqual({
      deadLetter: true,
      name: QueueName.BackgroundTask,
    });
  });

  it('supports bcrypt password verification inside workerd', async () => {
    const crypto = new WorkerCryptoRepository();
    const passwordHash = await crypto.hashPassword('long enough password', 4);

    expect(passwordHash).toMatch(/^\$2b\$04\$/);
    await expect(crypto.comparePassword('long enough password', passwordHash)).resolves.toBe(true);
    await expect(crypto.comparePassword('wrong password', passwordHash)).resolves.toBe(false);
  });

  it('produces standard SHA-256 hashes inside workerd', async () => {
    const crypto = new WorkerCryptoRepository();
    const expected = '0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5';

    await expect(crypto.sha256('same')).resolves.toBe(expected);
    await expect(crypto.sha256(new TextEncoder().encode('same'))).resolves.toBe(expected);
  });
});
