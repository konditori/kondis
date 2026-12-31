import { Effect } from 'effect';
import { isTimeZone } from 'src/dtos/activity.dto';
import { ForbiddenError } from 'src/errors';
import { isReadScope, SCOPES, type Scope } from 'src/permissions';
import { z } from 'zod';

export { SCOPES, type Scope } from 'src/permissions';
export const ScopeSchema = z.enum(SCOPES);
/**
The OAuth resource (and token audience) for the REST API: `/api/v1` on the origin of `KONDIS_MCP_PUBLIC_URL`.
Tokens issued for it work only on `/api/v1`, and tokens issued for the MCP URL work only on `/mcp`.
*/
export const apiResourceUrl = (mcpPublicUrl: string | undefined): string | undefined =>
  mcpPublicUrl ? `${new URL(mcpPublicUrl).origin}/api/v1` : undefined;

export type Principal = { userId: string; credentialId: string | null; scopes: ReadonlySet<Scope>; demo?: boolean };

const hasScope = (principal: Principal, scope: Scope): boolean =>
  Boolean(principal.userId) && principal.scopes.has(scope) && (!principal.demo || isReadScope(scope));

const missingScope = (scope: Scope) => new ForbiddenError({ message: `Required scope: ${scope}` });

/**
Fail with ForbiddenError unless the principal holds the scope.
*/
export const ensureScope = (principal: Principal, scope: Scope): Effect.Effect<void, ForbiddenError> =>
  hasScope(principal, scope) ? Effect.void : Effect.fail(missingScope(scope));

/**
The throwing form of ensureScope for Promise-based MCP handlers.
*/
export function requireScope(principal: Principal, scope: Scope): void {
  if (!hasScope(principal, scope)) {
    throw missingScope(scope);
  }
}

export const timezoneSchema = z.string().max(100).refine(isTimeZone, 'Use an IANA timezone');
