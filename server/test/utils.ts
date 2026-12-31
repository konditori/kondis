import { promiseService, type PromiseService } from 'src/effect';
import { ActivityType } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import type { BaseServiceDeps } from 'src/services/base.service';
import type { ActivityRecord } from 'src/types';

export const newTestService = <T extends object, M extends Record<string, unknown>>(
  Service: new (...dependencies: never[]) => T,
  dependencies: readonly unknown[],
  mocks: M,
): { sut: PromiseService<T>; mocks: M } => ({
  sut: promiseService(new Service(...(dependencies as never[]))),
  mocks,
});

// An activity as it is stored, with nothing computed yet.
export const newActivityRecord = (overrides: Partial<ActivityRecord> = {}): ActivityRecord => ({
  id: '00000000-0000-4000-8000-000000000002',
  upload_id: '00000000-0000-4000-8000-000000000004',
  user_id: '00000000-0000-4000-8000-000000000001',
  sport: ActivityType.Run,
  name: null,
  description: null,
  exclude_from_rankings: false,
  map_type: null,
  tags: [],
  revision: 1,
  started_at: new Date('2026-12-16T18:00:00.000Z'),
  timezone_offset_minutes: null,
  location: null,
  metrics_computed_at: null,
  best_efforts_computed_at: null,
  route_matches_computed_at: null,
  metrics: null,
  created_at: new Date('2026-12-16T18:00:00.000Z'),
  updated_at: new Date('2026-12-16T18:00:00.000Z'),
  ...overrides,
});

// Builds a complete BaseServiceDeps with inert stand-ins, so specs only wire
// the repositories their subject actually calls.
export const newServiceDeps = (overrides: Partial<BaseServiceDeps>): BaseServiceDeps => ({
  activityRepository: {} as never,
  configRepository: {} as never,
  cryptoRepository: {} as never,
  databaseRepository: {} as never,
  eventRepository: {} as never,
  fitRepository: {} as never,
  gpxRepository: {} as never,
  jobRepository: {} as never,
  liveActivityRepository: {} as never,
  logger: new ConsoleLogger({ logLevels: [] }),
  mediaRepository: {} as never,
  mcpPreferenceRepository: {} as never,
  rateLimitingRepository: {} as never,
  sessionRepository: {} as never,
  socialRepository: {} as never,
  storageRepository: {} as never,
  takeoutRepository: {} as never,
  tcxRepository: {} as never,
  uploadRepository: {} as never,
  userRepository: {} as never,
  ...overrides,
});
