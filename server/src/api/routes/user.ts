import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { type PromiseService } from 'src/effect';

import type { ApiEnv } from 'src/api/auth';
import { fileResponse, type FileReader } from 'src/api/file-response';
import { UserRole } from 'src/enum';
import { ForbiddenError, NotFoundError } from 'src/errors';
import type { UserService } from 'src/services/user.service';
import { smallAvatarPath } from 'src/utils/avatar';

export type { FileReader } from 'src/api/file-response';

export type UserReadRepository = {
  all: () => Promise<Array<{ password_hash: string }>>;
};
export type UserAvatarService = Pick<PromiseService<UserService>, 'avatarAbsolutePath' | 'avatarFile'>;
const avatarParams = z.object({ id: z.string() });
const binaryImageContent = {
  'image/*': { schema: { type: 'string' as const, format: 'binary' as const } },
};

const listUsersRoute = createRoute({
  method: 'get',
  path: '/users',
  operationId: 'UserController_list',
  parameters: [],
  responses: { 200: { description: '' } },
  tags: ['User'],
});

const avatarRoute = createRoute({
  method: 'get',
  path: '/users/{id}/avatar',
  operationId: 'UserController_avatarFile',
  request: { params: avatarParams },
  responses: {
    200: { description: 'Profile picture', content: binaryImageContent },
    206: { description: 'Requested profile picture byte range', content: binaryImageContent },
    304: { description: 'Profile picture was not modified' },
    404: { description: 'Profile picture does not exist' },
    416: { description: 'Requested byte range is not satisfiable' },
  },
  tags: ['User'],
});

export const registerUserReadRoutes = (
  app: OpenAPIHono<ApiEnv>,
  users: UserReadRepository,
  userService: UserAvatarService,
  files: FileReader,
): void => {
  registerUserListRoutes(app, users);
  registerUserAvatarRoute(app, userService, files);
};

export const registerUserAvatarRoute = (
  app: OpenAPIHono<ApiEnv>,
  userService: UserAvatarService,
  files: FileReader,
): void => {
  app.openapi(avatarRoute, async (context) => {
    const avatar = await userService.avatarFile(context.req.valid('param').id, context.get('user').id);
    if (!avatar.avatar_path || !avatar.avatar_mime_type || avatar.avatar_size === null) {
      throw new NotFoundError({ message: 'Profile picture does not exist' });
    }
    const send = (path: string, mimeType: string) =>
      fileResponse(context.req.raw, files, userService.avatarAbsolutePath(path), {
        missingMessage: 'Profile picture does not exist',
        headers: {
          'Content-Type': mimeType,
          'Content-Disposition': 'inline',
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    const { avatar_path: path, avatar_mime_type: mimeType } = avatar;
    const smallPath = smallAvatarPath(avatar);
    // A picture can be without its small copy, such as one from before there were any.
    return (await (smallPath
      ? send(smallPath, 'image/webp').catch(() => send(path, mimeType))
      : send(path, mimeType))) as never;
  });
};

export const registerUserListRoutes = (app: OpenAPIHono<ApiEnv>, users: UserReadRepository): void => {
  app.openapi(listUsersRoute, async (context) => {
    if (context.get('user').role !== UserRole.Admin) {
      throw new ForbiddenError({ message: 'Administrator access is required' });
    }
    const allUsers = await users.all();
    const result = allUsers.map(({ password_hash: _passwordHash, ...user }) => user);
    return context.json(result, 200) as never;
  });
};
