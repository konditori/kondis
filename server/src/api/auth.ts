import { createMiddleware } from 'hono/factory';

import { getAccessToken, type AuthenticatedUser } from 'src/auth';
import { DEMO_SESSION_ID } from 'src/demo/demo-provisioner';
import { UnitSystem, UserRole } from 'src/enum';
import { ForbiddenError } from 'src/errors';
import type { AuthenticatedSession } from 'src/repositories/session.repository';

export type ApiEnv = {
  Bindings: ApiBindings;
  Variables: {
    sessionId: string;
    user: AuthenticatedUser;
  };
};

export type ApiBindings = {
  incoming?: { socket?: { remoteAddress?: string } };
  outgoing?: unknown;
};

type IsPublicRequest = (method: string, path: string) => boolean;
// A fixed demo user, or a lookup for apps that serve many requests with different demo users.
export type DemoUser = AuthenticatedUser | (() => AuthenticatedUser | undefined);
type StoredUser = {
  id: string;
  email: string;
  role: UserRole;
  first_name: string;
  last_name: string;
  avatar_path?: string | null;
  unit_system?: UnitSystem;
};
export type ApiUserLookup = {
  findById: (id: string) => Promise<StoredUser | undefined>;
};
export type ApiSessionLookup = {
  findSession: (token: string) => Promise<AuthenticatedSession | undefined>;
};

export const createApiAuthMiddleware = (sessions: ApiSessionLookup, isPublic: IsPublicRequest, demoUser?: DemoUser) =>
  createMiddleware<ApiEnv>(async (context, next) => {
    if (context.req.matchedRoutes.every(({ method }) => method === 'ALL')) {
      await next();
      return;
    }
    if (isPublic(context.req.method, context.req.path)) {
      await next();
      return;
    }

    const demo = typeof demoUser === 'function' ? demoUser() : demoUser;
    if (demo) {
      context.set('user', demo);
      context.set('sessionId', DEMO_SESSION_ID);
      await next();
      return;
    }

    const token = getAccessToken({
      authorization: context.req.header('Authorization'),
      cookie: context.req.header('Cookie'),
      kondisAuthorization: context.req.header('X-Kondis-Authorization'),
    });
    if (!token) {
      return context.json({ message: 'Sign in is required', error: 'Unauthorized', statusCode: 401 }, 401);
    }

    const session = await sessions.findSession(token);
    if (!session) {
      return context.json({ message: 'Invalid or expired access token', error: 'Unauthorized', statusCode: 401 }, 401);
    }

    context.set('user', session.user);
    context.set('sessionId', session.id);
    await next();
  });

export const requireAdmin = createMiddleware<ApiEnv>(async (context, next) => {
  if (context.get('user').role !== UserRole.Admin) {
    throw new ForbiddenError({ message: 'Administrator access is required' });
  }
  await next();
});
