import type { OpenAPIHono } from '@hono/zod-openapi';

import type { ApiEnv } from 'src/api/auth';
import {
  registerActivityReadOnlyRoutes,
  registerActivityReadRoutes,
  type ActivityReadService,
} from 'src/api/routes/activity';
import {
  registerActivityImageMutationRoutes,
  registerActivityImageReadRoutes,
  registerActivityImageRoutes,
  type ActivityImageRouteService,
} from 'src/api/routes/activity-image';
import { registerActivityVideoRoutes, type ActivityVideoRouteService } from 'src/api/routes/activity-video';
import { registerAuthRoutes, type AuthRouteService } from 'src/api/routes/auth';
import { registerCapabilitiesRoutes } from 'src/api/routes/capabilities';
import { registerExportRoutes, type ExportRouteService } from 'src/api/routes/export';
import {
  registerJobCreateRoute,
  registerJobReadRoutes,
  registerJobRoutes,
  type JobRouteService,
} from 'src/api/routes/job';
import {
  registerLiveActivityReadRoutes,
  registerLiveActivityRoutes,
  type LiveActivityRouteService,
} from 'src/api/routes/live-activity';
import {
  registerSocialReadRoutes,
  type SocialActivityReadService,
  type SocialReadService,
} from 'src/api/routes/social';
import { registerSocialMutationRoutes, type SocialMutationService } from 'src/api/routes/social-mutations';
import { registerStravaRoutes, type StravaRouteService } from 'src/api/routes/strava';
import {
  registerStrengthReadRoutes,
  registerStrengthRoutes,
  type StrengthReadService,
  type StrengthRouteService,
} from 'src/api/routes/strength';
import {
  registerActivityUploadRoute,
  registerTakeoutImportRoutes,
  registerUploadRoutes,
  type UploadRouteService,
} from 'src/api/routes/upload';
import {
  registerUserAvatarRoute,
  registerUserListRoutes,
  registerUserReadRoutes,
  type FileReader,
  type UserAvatarService,
  type UserReadRepository,
} from 'src/api/routes/user';
import {
  registerUserMutationRoutes,
  registerUserProfileMutationRoutes,
  type UserCreationService,
  type UserMutationService,
} from 'src/api/routes/user-mutations';
import type { ConfigRepository } from 'src/contracts/config.repository';
import type { UploadReader } from 'src/types';

export type ApiRouteGroups = {
  activities: ActivityReadService & SocialActivityReadService;
  activityImages: ActivityImageRouteService;
  activityVideos?: ActivityVideoRouteService;
  // Whether the server converts videos. Without it, whether activityVideos is there.
  videos?: boolean;
  auth: AuthRouteService & UserCreationService;
  config: Pick<ConfigRepository, 'registrationEnabled' | 'trustProxyHeaders' | 'webProxySecret'>;
  // Exports need storage that keeps their parts; deployments without it leave the routes out.
  exports?: ExportRouteService;
  files: FileReader;
  jobs: JobRouteService;
  liveActivities: LiveActivityRouteService;
  sessions: import('src/api/auth').ApiSessionLookup;
  social: SocialReadService & SocialMutationService;
  strava: StravaRouteService;
  strength: StrengthRouteService;
  uploads: UploadReader;
  uploadService: UploadRouteService;
  userService: UserAvatarService & UserMutationService;
  users: import('src/api/auth').ApiUserLookup & UserReadRepository;
};

export type ApiRouteGroup = (app: OpenAPIHono<ApiEnv>, dependencies: ApiRouteGroups) => void;

export type WorkerPortableRouteDependencies = {
  activities: ActivityReadService & SocialActivityReadService;
  // Whether the server converts videos, as capabilities report it.
  videos?: boolean;
  jobs: Pick<JobRouteService, 'getAllJobStatus' | 'getJobHistory'>;
  liveActivities: Pick<LiveActivityRouteService, 'get' | 'getShared' | 'list'>;
  social: SocialReadService;
  strength: StrengthReadService;
  users: UserReadRepository;
};

export type WorkerQueueMutationDependencies = {
  jobs: Pick<JobRouteService, 'create'>;
};

export type WorkerStorageRouteDependencies = {
  activityImages: ActivityImageRouteService;
  activityVideos?: ActivityVideoRouteService;
  files: FileReader;
  uploads: UploadReader;
  uploadService: UploadRouteService;
  userService: UserAvatarService & UserMutationService;
};

export const registerWorkerPortableRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: WorkerPortableRouteDependencies,
): void => {
  registerCapabilitiesRoutes(app, { videos: dependencies.videos });
  registerActivityReadOnlyRoutes(app, dependencies.activities);
  registerUserListRoutes(app, dependencies.users);
  registerSocialReadRoutes(app, dependencies.social, dependencies.activities, dependencies.strength);
  registerJobReadRoutes(app, dependencies.jobs);
  registerLiveActivityReadRoutes(app, dependencies.liveActivities);
  registerStrengthReadRoutes(app, dependencies.strength);
};

export const registerWorkerQueueMutationRoutes = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: WorkerQueueMutationDependencies,
): void => {
  registerJobCreateRoute(app, dependencies.jobs);
};

export const registerWorkerStorageReadRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: WorkerStorageRouteDependencies,
): void => {
  registerActivityImageReadRoutes(app, dependencies.activityImages, dependencies.files);
  registerUserAvatarRoute(app, dependencies.userService, dependencies.files);
};

export const registerWorkerStorageMutationRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: WorkerStorageRouteDependencies,
): void => {
  registerUploadRoutes(app, dependencies.uploadService, dependencies.uploads);
  registerActivityImageMutationRoutes(app, dependencies.activityImages, dependencies.uploads);
  if (dependencies.activityVideos) {
    registerActivityVideoRoutes(app, dependencies.activityVideos);
  }
  registerUserProfileMutationRoutes(app, dependencies.userService, dependencies.uploads);
};

export const registerWorkerActivityUploadRoute = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: Pick<WorkerStorageRouteDependencies, 'uploads' | 'uploadService'>,
): void => {
  registerActivityUploadRoute(app, dependencies.uploadService, dependencies.uploads);
};

export const registerWorkerTakeoutImportRoutes = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: Pick<WorkerStorageRouteDependencies, 'uploads' | 'uploadService'>,
): void => {
  registerTakeoutImportRoutes(app, dependencies.uploadService);
};

export const registerWorkerStorageRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: WorkerStorageRouteDependencies,
): void => {
  registerWorkerStorageReadRouteGroups(app, dependencies);
  registerWorkerStorageMutationRouteGroups(app, dependencies);
};

type RouteGroupOptions = {
  auth?: Parameters<typeof registerAuthRoutes>[4];
};

export const registerPortableRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: ApiRouteGroups,
  { auth }: RouteGroupOptions = {},
): void => {
  registerCapabilitiesRoutes(app, { videos: dependencies.videos ?? Boolean(dependencies.activityVideos) });
  registerActivityReadRoutes(app, dependencies.activities);
  registerUserReadRoutes(app, dependencies.users, dependencies.userService, dependencies.files);
  registerSocialReadRoutes(app, dependencies.social, dependencies.activities, dependencies.strength);
  registerAuthRoutes(app, dependencies.auth, dependencies.users, dependencies.config, auth);
  registerJobRoutes(app, dependencies.jobs);
  registerLiveActivityRoutes(app, dependencies.liveActivities);
  registerStrengthRoutes(app, dependencies.strength);
};

export const registerAllRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: ApiRouteGroups,
  options?: RouteGroupOptions,
): void => {
  registerPortableRouteGroups(app, dependencies, options);
  registerActivityImageRoutes(app, dependencies.activityImages, dependencies.uploads, dependencies.files);
  if (dependencies.activityVideos) {
    registerActivityVideoRoutes(app, dependencies.activityVideos);
  }
  registerUserMutationRoutes(app, dependencies.auth, dependencies.userService, dependencies.uploads);
  registerSocialMutationRoutes(app, dependencies.social);
  registerUploadRoutes(app, dependencies.uploadService, dependencies.uploads);
  registerStravaRoutes(app, dependencies.strava);
  if (dependencies.exports) {
    registerExportRoutes(app, dependencies.exports);
  }
};
