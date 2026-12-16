import { Effect } from 'effect';
import { ForbiddenError } from 'src/errors';
import { z } from 'zod';

export const SCOPES = [
  'profile:read',
  'activities:read',
  'activities:write',
  'activities:import',
  'location:read',
] as const;
export const ScopeSchema = z.enum(SCOPES);
export type Scope = z.infer<typeof ScopeSchema>;
/**
The OAuth resource (and token audience) for the REST API: `/api/v1` on the origin of `KONDIS_MCP_PUBLIC_URL`.
Tokens issued for it work only on `/api/v1`, and tokens issued for the MCP URL work only on `/mcp`.
*/
export const apiResourceUrl = (mcpPublicUrl: string | undefined): string | undefined =>
  mcpPublicUrl ? `${new URL(mcpPublicUrl).origin}/api/v1` : undefined;

export type Principal = { userId: string; credentialId: string | null; scopes: ReadonlySet<Scope>; demo?: boolean };

const hasScope = (principal: Principal, scope: Scope): boolean =>
  Boolean(principal.userId) &&
  principal.scopes.has(scope) &&
  !(principal.demo && ['activities:write', 'activities:import'].includes(scope));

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

export const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('');
export const hash = async (value: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
export const timezoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Use an IANA timezone');
