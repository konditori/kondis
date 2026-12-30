import { ActivityType, LiveActivityStatus } from 'src/enum';
import { NotFoundError } from 'src/errors';
import { type LiveActivityRepository } from 'src/repositories/live-activity.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { LiveService } from 'src/services/live-activity.service';
import { newServiceDeps, newTestService } from 'test/utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const WORKOUT_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';

const liveActivity = (overrides: Record<string, unknown> = {}) => ({
  id: WORKOUT_ID,
  user_id: USER_ID,
  client_session_id: '00000000-0000-4000-8000-000000000003',
  sport: ActivityType.Run,
  started_at: new Date('2026-08-17T08:00:00.000Z'),
  status: LiveActivityStatus.Recording,
  elapsed_seconds: 20,
  distance_meters: 100,
  last_sequence: 2,
  last_point_at: new Date('2026-08-17T08:00:20.000Z'),
  last_received_at: new Date('2026-08-17T08:00:20.000Z'),
  share_token_hash: null,
  share_expires_at: null,
  created_at: new Date('2026-08-17T08:00:00.000Z'),
  updated_at: new Date('2026-08-17T08:00:20.000Z'),
  ...overrides,
});

const change = (status: 'recording' | 'paused' | 'ended') => ({ status, elapsedSeconds: 30, distanceMeters: 140 });

describe(LiveService.name, () => {
  const getById = vi.fn();
  const getByClientSessionId = vi.fn();
  const create = vi.fn();
  const deleteById = vi.fn(() => Promise.resolve());
  const deleteOtherSessions = vi.fn(() => Promise.resolve());
  const clearShareToken = vi.fn(() => Promise.resolve());
  const appendPoints = vi.fn();
  const updateProgress = vi.fn();
  const setShareToken = vi.fn(() => Promise.resolve());
  const getRoute = vi.fn();
  const getPoint = vi.fn();
  const emit = vi.fn(() => Promise.resolve());

  const repository = {
    getById,
    getByClientSessionId,
    create,
    deleteById,
    deleteOtherSessions,
    appendPoints,
    updateProgress,
    setShareToken,
    clearShareToken,
    getRoute,
    getPoint,
  } as unknown as LiveActivityRepository;
  const setup = () =>
    newTestService(
      LiveService,
      [
        newServiceDeps({
          liveActivityRepository: repository,
          cryptoRepository: new NodeCryptoRepository(),
          eventRepository: { emit } as never,
          socialRepository: { getUser: vi.fn(() => Promise.resolve(undefined)) } as never,
        }),
      ],
      { repository, emit },
    );

  beforeEach(() => {
    vi.clearAllMocks();
    getById.mockResolvedValue(liveActivity());
    getByClientSessionId.mockResolvedValue(undefined);
    create.mockResolvedValue(liveActivity());
    appendPoints.mockResolvedValue(liveActivity({ last_sequence: 3 }));
    getRoute.mockResolvedValue([]);
    getPoint.mockResolvedValue({ recorded_at: new Date('2026-08-17T08:00:20.000Z'), longitude: 11.9, latitude: 57.7 });
  });

  it('deletes an ended demo activity and its stale predecessor sessions', async () => {
    const { sut } = setup();

    await sut.deleteOtherSessions(USER_ID, '00000000-0000-4000-8000-000000000003');
    await sut.delete(WORKOUT_ID, USER_ID);

    expect(deleteOtherSessions).toHaveBeenCalledWith(USER_ID, '00000000-0000-4000-8000-000000000003');
    expect(deleteById).toHaveBeenCalledWith(WORKOUT_ID, USER_ID);
  });

  it('acknowledges point batches without returning the growing route to the phone', async () => {
    const { sut } = setup();

    await expect(
      sut.appendPoints(WORKOUT_ID, USER_ID, {
        elapsedSeconds: 30,
        distanceMeters: 140,
        points: [
          {
            sequence: 3,
            recordedAt: '2026-08-17T08:00:30.000Z',
            latitude: 57.7,
            longitude: 11.9,
            accuracyMeters: 5,
          },
        ],
      }),
    ).resolves.toEqual({ id: WORKOUT_ID, lastSequence: 3 });
    expect(appendPoints).toHaveBeenCalledOnce();
    expect(updateProgress).not.toHaveBeenCalled();
    expect(getRoute).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      'LiveActivityUpdated',
      USER_ID,
      expect.objectContaining({
        id: WORKOUT_ID,
        lastSequence: 3,
        position: [11.9, 57.7],
      }),
    );
  });

  it('answers a repeated start with the last sequence but without the route', async () => {
    const { sut } = setup();
    getByClientSessionId.mockResolvedValue(liveActivity());

    await expect(
      sut.create(USER_ID, {
        clientSessionId: '00000000-0000-4000-8000-000000000003',
        sport: ActivityType.Run,
        startedAt: '2026-08-17T08:00:00.000Z',
      }),
    ).resolves.toMatchObject({ id: WORKOUT_ID, lastSequence: 2, route: [] });
    expect(create).not.toHaveBeenCalled();
    expect(getRoute).not.toHaveBeenCalled();
  });

  it('answers a state change with the updated last sequence but without the route', async () => {
    const { sut } = setup();
    // Two points arrived since the activity was read.
    updateProgress.mockResolvedValue(liveActivity({ status: LiveActivityStatus.Paused, last_sequence: 4 }));

    await expect(
      sut.updateState(WORKOUT_ID, USER_ID, {
        status: LiveActivityStatus.Paused,
        elapsedSeconds: 30,
        distanceMeters: 140,
      }),
    ).resolves.toMatchObject({ status: LiveActivityStatus.Paused, lastSequence: 4, route: [] });
    expect(getRoute).not.toHaveBeenCalled();
  });

  it('leaves a discarded activity as it is and answers without the route', async () => {
    const { sut } = setup();
    getById.mockResolvedValue(liveActivity({ status: LiveActivityStatus.Discarded }));

    await expect(
      sut.updateState(WORKOUT_ID, USER_ID, {
        status: LiveActivityStatus.Ended,
        elapsedSeconds: 30,
        distanceMeters: 140,
      }),
    ).resolves.toMatchObject({ status: LiveActivityStatus.Discarded, lastSequence: 2, route: [] });
    expect(updateProgress).not.toHaveBeenCalled();
    expect(getRoute).not.toHaveBeenCalled();
  });

  describe('announcing a state change', () => {
    it.each(['paused', 'recording', 'ended'] as const)('tells the owner that a recording is %s', async (status) => {
      const { sut } = setup();
      updateProgress.mockResolvedValue(
        liveActivity({ status, elapsed_seconds: 30, distance_meters: 140, last_sequence: 4 }),
      );

      await sut.updateState(WORKOUT_ID, USER_ID, change(status));

      expect(getPoint).toHaveBeenCalledExactlyOnceWith(WORKOUT_ID, 4);
      expect(emit).toHaveBeenCalledExactlyOnceWith('LiveActivityUpdated', USER_ID, {
        id: WORKOUT_ID,
        status,
        elapsedSeconds: 30,
        distanceMeters: 140,
        lastSequence: 4,
        recordedAt: '2026-08-17T08:00:20.000Z',
        position: [11.9, 57.7],
      });
    });

    it('names no position for a recording without points', async () => {
      const { sut } = setup();
      updateProgress.mockResolvedValue(liveActivity({ status: LiveActivityStatus.Ended, last_sequence: 0 }));

      await sut.updateState(WORKOUT_ID, USER_ID, change('ended'));

      expect(getPoint).not.toHaveBeenCalled();
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'LiveActivityUpdated',
        USER_ID,
        expect.objectContaining({ status: 'ended', lastSequence: 0, recordedAt: null, position: null }),
      );
    });

    it('says nothing about a strength workout, a discarded recording or one that is gone', async () => {
      const { sut } = setup();
      updateProgress.mockResolvedValueOnce(liveActivity({ progress: { exercises: [] } }));
      await sut.updateState(WORKOUT_ID, USER_ID, change('ended'));
      updateProgress.mockResolvedValueOnce(undefined);
      await sut.updateState(WORKOUT_ID, USER_ID, change('ended'));
      getById.mockResolvedValue(liveActivity({ status: LiveActivityStatus.Discarded }));
      await sut.updateState(WORKOUT_ID, USER_ID, change('ended'));
      await sut.discard(WORKOUT_ID, USER_ID);

      expect(emit).not.toHaveBeenCalled();
    });

    it.each([
      ['the event cannot be sent', () => emit.mockRejectedValueOnce(new Error('down'))],
      ['the point cannot be read', () => getPoint.mockRejectedValueOnce(new Error('down'))],
    ])('answers the phone when %s', async (_, fail) => {
      const { sut } = setup();
      updateProgress.mockResolvedValue(liveActivity({ status: LiveActivityStatus.Ended }));
      fail();

      await expect(sut.updateState(WORKOUT_ID, USER_ID, change('ended'))).resolves.toMatchObject({ status: 'ended' });
    });
  });

  it('leaves points that arrive after the end of a recording out', async () => {
    const { sut } = setup();
    getById.mockResolvedValue(liveActivity({ status: LiveActivityStatus.Ended }));

    await expect(
      sut.appendPoints(WORKOUT_ID, USER_ID, { elapsedSeconds: 30, distanceMeters: 140, points: [] }),
    ).resolves.toEqual({ id: WORKOUT_ID, lastSequence: 2 });
    expect(appendPoints).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('reads the route up to the sequence it reports, from the start unless asked otherwise', async () => {
    const { sut } = setup();
    getRoute.mockResolvedValue([[11.9, 57.7]]);

    await expect(sut.get(WORKOUT_ID, USER_ID)).resolves.toMatchObject({ lastSequence: 2, route: [[11.9, 57.7]] });
    expect(getRoute).toHaveBeenLastCalledWith(WORKOUT_ID, 0, 2);

    await sut.get(WORKOUT_ID, USER_ID, 1);
    expect(getRoute).toHaveBeenLastCalledWith(WORKOUT_ID, 1, 2);
  });

  it('says when it answered, next to when the phone was last heard', async () => {
    vi.useFakeTimers({ now: new Date('2026-08-17T08:00:27.500Z') });
    const { sut } = setup();
    try {
      await expect(sut.get(WORKOUT_ID, USER_ID, 2)).resolves.toMatchObject({
        lastReceivedAt: '2026-08-17T08:00:20.000Z',
        answeredAt: '2026-08-17T08:00:27.500Z',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not read points when there are none after the requested sequence', async () => {
    const { sut } = setup();

    await expect(sut.get(WORKOUT_ID, USER_ID, 2)).resolves.toMatchObject({ lastSequence: 2, route: [] });
    expect(getRoute).not.toHaveBeenCalled();
  });

  it('does not mint a public link for a activity outside the caller account', async () => {
    const { sut } = setup();
    getById.mockResolvedValue(undefined);

    await expect(sut.createShare(WORKOUT_ID, USER_ID)).rejects.toBeInstanceOf(NotFoundError);
    expect(setShareToken).not.toHaveBeenCalled();
  });

  it('mints only expiring public links', async () => {
    const { sut } = setup();

    const result = await sut.createShare(WORKOUT_ID, USER_ID);

    expect(result.token).toHaveLength(32);
    expect(new Date(result.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(setShareToken).toHaveBeenCalledWith(WORKOUT_ID, expect.any(String), expect.any(Date));
  });
});
