import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';

import { routeScopes } from 'src/api/scopes';
import { getAccessToken, type AuthenticatedUser } from 'src/auth';
import { DEMO_SESSION_ID } from 'src/demo/demo-provisioner';
import { UnitSystem, UserRole } from 'src/enum';
import { ForbiddenError } from 'src/errors';
import { SCOPES, type Principal, type Scope } from 'src/mcp/context';
import type { RateLimitOptions } from 'src/repositories/rate-limiting.repository';
import type { AuthenticatedSession } from 'src/repositories/session.repository';
import type { RequestClientContext } from 'src/utils/request-client-id';

export type ApiEnv = {
  Bindings: ApiBindings;
  Variables: {
    sessionId: string;
    user: AuthenticatedUser;
    // Set when an API key or OAuth access token made the request instead of a signed-in session.
    credential?: { id: string; scopes: ReadonlySet<Scope> };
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

export type ApiCredentialLookup = {
  // API keys and OAuth access tokens. OAuth tokens only match when issued for `audience`.
  // A key limited to IP ranges rejects any other address with ForbiddenError.
  keys: {
    authenticate: (secret: string, audience: string, clientAddress?: string) => Promise<Principal | undefined>;
  };
  // The caller's address, when the deployment can trust one. Keys limited to IP ranges refuse callers without one.
  clientAddress?: (context: RequestClientContext) => string | undefined;
  users: Pick<ApiUserLookup, 'findById'>;
  rateLimiting: { consume: (clientId: string, options: RateLimitOptions) => Promise<void> };
  // The REST API's OAuth resource URL, or undefined when OAuth is not configured.
  audience: string | undefined;
};

const CREDENTIAL_RATE_LIMIT = { label: 'ApiCredential', maxAttempts: 120, windowMs: 60_000 };
const CREDENTIAL_USER_RATE_LIMIT = { label: 'ApiCredentialUser', maxAttempts: 240, windowMs: 60_000 };

const resourceMetadata = (audience: string | undefined) =>
  audience ? `resource_metadata="${new URL(audience).origin}/.well-known/oauth-protected-resource/api/v1"` : undefined;

const bearerChallenge = (...parameters: (string | undefined)[]) =>
  `Bearer ${parameters.filter(Boolean).join(', ')}`.trimEnd();

export const createApiAuthMiddleware = (
  sessions: ApiSessionLookup,
  isPublic: IsPublicRequest,
  demoUser?: DemoUser,
  credentials?: ApiCredentialLookup,
) =>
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

    // API keys and OAuth access tokens start with `kondis_`; session tokens never do. Only headers carry them.
    const headerToken = getAccessToken({
      authorization: context.req.header('Authorization'),
      kondisAuthorization: context.req.header('X-Kondis-Authorization'),
    });
    if (credentials && headerToken?.startsWith('kondis_')) {
      const principal = await credentials.keys.authenticate(
        headerToken,
        credentials.audience ?? '',
        credentials.clientAddress?.(context),
      );
      if (!principal?.credentialId) {
        context.header(
          'WWW-Authenticate',
          bearerChallenge('error="invalid_token"', resourceMetadata(credentials.audience)),
        );
        return context.json(
          { message: 'Invalid or expired access token', error: 'Unauthorized', statusCode: 401 },
          401,
        );
      }
      await credentials.rateLimiting.consume(principal.credentialId, CREDENTIAL_RATE_LIMIT);
      await credentials.rateLimiting.consume(principal.userId, CREDENTIAL_USER_RATE_LIMIT);

      const route = context.req.matchedRoutes.findLast(({ method }) => method !== 'ALL');
      const required = route && routeScopes(route.method, stripApiPrefix(route.path));
      if (!required) {
        return context.json(
          { message: 'This endpoint needs a signed-in session', error: 'Forbidden', statusCode: 403 },
          403,
        );
      }
      const missing = required.filter((scope) => !principal.scopes.has(scope));
      if (missing.length > 0) {
        const scope = SCOPES.filter((value) => principal.scopes.has(value) || missing.includes(value)).join(' ');
        context.header(
          'WWW-Authenticate',
          bearerChallenge('error="insufficient_scope"', `scope="${scope}"`, resourceMetadata(credentials.audience)),
        );
        return context.json(
          { message: `Required scope: ${missing.join(' ')}`, error: 'Forbidden', statusCode: 403, scopes: missing },
          403,
        );
      }

      const user = await credentials.users.findById(principal.userId);
      if (!user) {
        return context.json(
          { message: 'Invalid or expired access token', error: 'Unauthorized', statusCode: 401 },
          401,
        );
      }
      context.set('user', {
        id: user.id,
        email: user.email,
        role: user.role,
        firstName: user.first_name,
        lastName: user.last_name,
      });
      context.set('sessionId', '');
      context.set('credential', { id: principal.credentialId, scopes: principal.scopes });
      await next();
      return;
    }

    const session = await sessions.findSession(token);
    if (!session) {
      return context.json({ message: 'Invalid or expired access token', error: 'Unauthorized', statusCode: 401 }, 401);
    }

    context.set('user', session.user);
    context.set('sessionId', session.id);
    await next();
  });

/**
Whether this request may see coordinates and activity locations: always with a session, and with a key or OAuth
token only when it holds `location:read`. Write endpoints that echo a location back blank it otherwise, so editing
an activity can't be used to read where it took place.
*/
export const canReadLocation = (context: Context<ApiEnv>): boolean => {
  const credential = context.get('credential');
  return !credential || credential.scopes.has('location:read');
};

const API_PREFIX = '/api/v1';
const stripApiPrefix = (path: string) => (path.startsWith(`${API_PREFIX}/`) ? path.slice(API_PREFIX.length) : path);

export const requireAdmin = createMiddleware<ApiEnv>(async (context, next) => {
  if (context.get('user').role !== UserRole.Admin) {
    throw new ForbiddenError({ message: 'Administrator access is required' });
  }
  await next();
});
