import type { OpenAPIHono } from '@hono/zod-openapi';

import type { ApiEnv } from 'src/api/auth';
import type { FileReader } from 'src/api/file-response';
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
import { registerJobReadRoutes, registerJobRoutes, type JobRouteService } from 'src/api/routes/job';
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
import { registerUploadRoutes, type UploadRouteService } from 'src/api/routes/upload';
import {
  registerUserAvatarRoute,
  registerUserListRoutes,
  registerUserReadRoutes,
  type UserAvatarService,
  type UserReadRepository,
} from 'src/api/routes/user';
import {
  registerUserMutationRoutes,
  registerUserProfileMutationRoutes,
  type UserCreationService,
  type UserMutationService,
} from 'src/api/routes/user-mutations';
import type { EnvConfigRepository } from 'src/repositories/env-config.repository';
import type { UploadReader } from 'src/types';

export type ApiRouteGroups = {
  activities: ActivityReadService & SocialActivityReadService;
  activityImages: ActivityImageRouteService;
  activityVideos?: ActivityVideoRouteService;
  // Whether the server converts videos. Without it, whether activityVideos is there.
  videos?: boolean;
  auth: AuthRouteService & UserCreationService;
  config: Pick<
    EnvConfigRepository,
    'registrationEnabled' | 'trustProxyHeaders' | 'runsOnCloudflare' | 'webProxySecret'
  >;
  // Exports need storage that keeps their parts; deployments without it leave the routes out.
  exports?: ExportRouteService;
  files: FileReader;
  jobs: JobRouteService;
  liveActivities: LiveActivityRouteService;
  social: SocialReadService & SocialMutationService;
  strava: StravaRouteService;
  strength: StrengthRouteService;
  uploads: UploadReader;
  uploadService: UploadRouteService;
  userService: UserAvatarService & UserMutationService;
  users: UserReadRepository;
};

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

type RouteGroupOptions = {
  auth?: Parameters<typeof registerAuthRoutes>[3];
};

export const registerAllRouteGroups = (
  app: OpenAPIHono<ApiEnv>,
  dependencies: ApiRouteGroups,
  { auth }: RouteGroupOptions = {},
): void => {
  registerCapabilitiesRoutes(app, { videos: dependencies.videos ?? Boolean(dependencies.activityVideos) });
  registerActivityReadRoutes(app, dependencies.activities);
  registerUserReadRoutes(app, dependencies.users, dependencies.userService, dependencies.files);
  registerSocialReadRoutes(app, dependencies.social, dependencies.activities, dependencies.strength);
  registerAuthRoutes(app, dependencies.auth, dependencies.config, auth);
  registerJobRoutes(app, dependencies.jobs);
  registerLiveActivityRoutes(app, dependencies.liveActivities);
  registerStrengthRoutes(app, dependencies.strength);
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
