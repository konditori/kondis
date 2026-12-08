import { promiseService } from 'src/effect';
import { describe, expect, it, vi } from 'vitest';

import { NotFoundError } from 'src/errors';
import type { PostgresRealtimeRepository } from 'src/repositories/node/postgres-realtime.repository';
import { SocialService } from 'src/services/social.service';
import { newServiceDeps } from 'test/utils';
const makeService = () => {
  const social = {
    canViewActivity: vi.fn(),
    updateComment: vi.fn(),
  };
  const service = promiseService(
    new SocialService(
      newServiceDeps({ socialRepository: social as never, eventRepository: {} as PostgresRealtimeRepository }),
    ),
  );
  return { service, social };
};

describe(SocialService.name, () => {
  it('rejects likes for activities the viewer cannot access', async () => {
    const { service, social } = makeService();
    social.canViewActivity.mockResolvedValue(undefined);

    await expect(service.like('activity-id', 'viewer-id', true)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('commits a notification before emitting its websocket event', async () => {
    const order: string[] = [];
    const eventRepository = {
      emit: vi.fn(() => {
        order.push('emit');
        return Promise.resolve();
      }),
    };
    const social = {
      createNotification: vi.fn(() => {
        order.push('insert', 'commit');
        return Promise.resolve({
          id: 'notification-id',
          type: 'activity_like' as const,
          activity_id: 'activity-id',
          created_at: new Date('2026-08-18T12:00:00.000Z'),
          actor_id: 'actor-id',
          user_id: 'recipient-id',
          read_at: null,
        });
      }),
    };
    const service = promiseService(
      new SocialService(
        newServiceDeps({ socialRepository: social as never, eventRepository: eventRepository as never }),
      ),
    );

    await (
      service as unknown as {
        notify: (...args: unknown[]) => Promise<void>;
      }
    ).notify('recipient-id', 'actor-id', 'activity_like', 'activity-id');

    expect(order).toEqual(['insert', 'commit', 'emit']);
  });

  it('rejects comment reads for activities the viewer cannot access', async () => {
    const { service, social } = makeService();
    social.canViewActivity.mockResolvedValue(undefined);

    await expect(service.comments('activity-id', 'viewer-id')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects comment creation for activities the viewer cannot access', async () => {
    const { service, social } = makeService();
    social.canViewActivity.mockResolvedValue(undefined);

    await expect(service.addComment('activity-id', 'viewer-id', 'Hello')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects comment edits for activities the viewer can no longer access', async () => {
    const { service, social } = makeService();
    social.canViewActivity.mockResolvedValue(undefined);

    await expect(service.updateComment('activity-id', 'comment-id', 'viewer-id', 'Edited')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(social.updateComment).not.toHaveBeenCalled();
  });
});
