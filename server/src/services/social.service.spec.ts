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
