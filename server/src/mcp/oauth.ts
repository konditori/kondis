import { Effect } from 'effect';
import { inTransaction, type TransactionRepository } from 'src/contracts/transaction.repository';
import { effectRepository, fromPromise, type EffectRepository } from 'src/effect';
import { BadRequestError } from 'src/errors';
import { apiResourceUrl, SCOPES, ScopeSchema, type Scope } from 'src/mcp/context';
import type { McpCredentialRepository } from 'src/repositories/mcp-credential.repository';
import type { McpOAuthRepository } from 'src/repositories/mcp-oauth.repository';
import { randomHexToken, sha256Hex } from 'src/utils/hash';
import { z } from 'zod';

const redirectSchema = z
  .string()
  .url()
  .max(2000)
  .refine((value) => {
    const url = new URL(value);
    return (
      !url.hash &&
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
    );
  }, 'Redirects must use HTTPS or loopback HTTP');
export const AuthorizationSchema = z.object({
  client_id: z.string().max(200),
  redirect_uri: redirectSchema,
  response_type: z.literal('code'),
  code_challenge_method: z.literal('S256'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  resource: z.string().url(),
  scope: z.string().max(1000).default('activities:read'),
  state: z.string().min(1).max(1000),
});
export const RegistrationSchema = z.object({
  client_name: z.string().trim().min(1).max(80),
  redirect_uris: z.array(redirectSchema).min(1).max(10),
  token_endpoint_auth_method: z.literal('none').default('none'),
  grant_types: z
    .array(z.enum(['authorization_code', 'refresh_token']))
    .default(['authorization_code', 'refresh_token']),
  response_types: z.array(z.literal('code')).default(['code']),
});

export class McpOAuthService {
  private readonly oauth: EffectRepository<McpOAuthRepository>;
  private readonly credentials: EffectRepository<McpCredentialRepository>;
  // A client names one of these as its `resource`, and the token it gets works only there.
  private readonly resources: ReadonlyMap<string, 'mcp' | 'api'>;

  constructor(
    oauth: McpOAuthRepository,
    credentials: McpCredentialRepository,
    private readonly transactions: TransactionRepository,
    readonly publicUrl: string,
  ) {
    this.oauth = effectRepository(oauth);
    this.credentials = effectRepository(credentials);
    const api = apiResourceUrl(publicUrl || undefined);
    this.resources = new Map(
      api
        ? [
            [publicUrl, 'mcp'],
            [api, 'api'],
          ]
        : [],
    );
  }

  register(input: z.infer<typeof RegistrationSchema>) {
    return Effect.gen(this, function* () {
      const v = RegistrationSchema.parse(input);
      const id = crypto.randomUUID();
      yield* this.oauth.createClient(id, v.client_name, v.redirect_uris);
      return { client_id: id, ...v };
    });
  }

  validate(input: z.infer<typeof AuthorizationSchema>) {
    return Effect.gen(this, function* () {
      const v = AuthorizationSchema.parse(input);
      const audience = this.resources.get(v.resource);
      if (!audience) {
        return yield* Effect.fail(new BadRequestError({ message: 'Invalid resource' }));
      }
      const scopes = [...new Set(z.array(ScopeSchema).min(1).max(SCOPES.length).parse(v.scope.split(' ')))];
      const client = yield* this.oauth.findClient(v.client_id);
      if (!client?.redirect_uris.includes(v.redirect_uri)) {
        return yield* Effect.fail(new BadRequestError({ message: 'Unregistered client or redirect URI' }));
      }
      return { request: v, clientName: client.name, scopes, audience };
    });
  }

  authorize(userId: string, input: z.infer<typeof AuthorizationSchema>, allowed: boolean) {
    return Effect.gen(this, function* () {
      const { request: v, scopes } = yield* this.validate(input);
      const url = new URL(v.redirect_uri);
      url.searchParams.set('state', v.state);
      url.searchParams.set('iss', new URL(this.publicUrl).origin);
      if (!allowed) {
        url.searchParams.set('error', 'access_denied');
        return url.href;
      }
      const code = randomHexToken();
      const codeHash = yield* fromPromise(() => sha256Hex(code));
      yield* this.oauth.createCode({
        hash: codeHash,
        userId,
        clientId: v.client_id,
        redirectUri: v.redirect_uri,
        challenge: v.code_challenge,
        audience: v.resource,
        scopes,
        expiresAt: new Date(Date.now() + 300_000),
      });
      url.searchParams.set('code', code);
      return url.href;
    });
  }

  exchange(form: Record<string, string>) {
    return Effect.gen(this, function* () {
      const v = z
        .object({
          grant_type: z.enum(['authorization_code', 'refresh_token']),
          client_id: z.string().max(200),
          resource: z.string().refine((resource) => this.resources.has(resource)),
          code: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          redirect_uri: redirectSchema.optional(),
          code_verifier: z
            .string()
            .regex(/^[A-Za-z0-9._~-]{43,128}$/)
            .optional(),
          refresh_token: z
            .string()
            .regex(/^kondis_refresh_[a-f0-9]{64}$/)
            .optional(),
        })
        .parse(form);
      const accessToken = `kondis_${randomHexToken()}`;
      const refreshToken = `kondis_refresh_${randomHexToken()}`;
      const accessHash = yield* fromPromise(() => sha256Hex(accessToken));
      const refreshHash = yield* fromPromise(() => sha256Hex(refreshToken));
      const expiresAt = new Date(Date.now() + 3_600_000);
      const scopes = yield* inTransaction(this.transactions, (transaction) =>
        Effect.gen(this, function* () {
          if (v.grant_type === 'refresh_token') {
            const previousRefreshToken = v.refresh_token;
            if (!previousRefreshToken) {
              return yield* Effect.fail(new BadRequestError({ message: 'invalid_grant' }));
            }
            const result = yield* this.credentials.rotateOAuth(
              {
                previousRefreshHash: yield* fromPromise(() => sha256Hex(previousRefreshToken)),
                accessHash,
                refreshHash,
                expiresAt,
                clientId: v.client_id,
                audience: v.resource,
              },
              transaction,
            );
            if (!result) {
              return yield* Effect.fail(new BadRequestError({ message: 'invalid_grant' }));
            }
            return result.scopes as Scope[];
          }
          const { code: authorizationCode, code_verifier: codeVerifier } = v;
          if (!authorizationCode || !codeVerifier || !v.redirect_uri) {
            return yield* Effect.fail(new BadRequestError({ message: 'invalid_grant' }));
          }
          const challengeBytes = new Uint8Array(
            yield* fromPromise(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))),
          );
          const challenge = btoa(String.fromCodePoint(...challengeBytes))
            .replaceAll('+', '-')
            .replaceAll('/', '_')
            .replace(/=+$/, '');
          const code = yield* this.oauth.consumeCode(
            {
              hash: yield* fromPromise(() => sha256Hex(authorizationCode)),
              clientId: v.client_id,
              redirectUri: v.redirect_uri,
              challenge,
              audience: v.resource,
            },
            transaction,
          );
          if (!code) {
            return yield* Effect.fail(new BadRequestError({ message: 'invalid_grant' }));
          }
          const client = yield* this.oauth.findClient(v.client_id, transaction);
          if (!client) {
            return yield* Effect.fail(new BadRequestError({ message: 'invalid_grant' }));
          }
          yield* this.credentials.createOAuth(
            {
              userId: code.user_id,
              name: client.name,
              accessHash,
              refreshHash,
              clientId: v.client_id,
              audience: v.resource,
              scopes: code.scopes,
              expiresAt,
              refreshExpiresAt: new Date(Date.now() + 30 * 86_400_000),
            },
            transaction,
          );
          return code.scopes as Scope[];
        }),
      );
      return {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: scopes.join(' '),
      };
    });
  }

  revoke(secret: string, clientId: string) {
    return Effect.gen(this, function* () {
      const digest = yield* fromPromise(() => sha256Hex(secret));
      yield* this.credentials.revokeOAuth(clientId, digest);
    });
  }
}
