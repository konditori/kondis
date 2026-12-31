import { Effect } from 'effect';
import { toAuthenticatedUser, type AuthenticatedUser } from 'src/auth';
import { inTransaction, type TransactionRepository } from 'src/contracts/transaction.repository';
import { effectRepository, fromPromise, type EffectRepository } from 'src/effect';
import { BadRequestError, ForbiddenError, type AppError } from 'src/errors';
import { SCOPES, ScopeSchema, type Principal, type Scope } from 'src/mcp/context';
import type { McpCredentialRepository } from 'src/repositories/mcp-credential.repository';
import { randomHexToken, sha256Hex } from 'src/utils/hash';
import { isAddressAllowed, isRange } from 'src/utils/ip-range';
import { z } from 'zod';

export const CreateKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(ScopeSchema).min(1).max(SCOPES.length),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  // IP addresses and CIDR ranges the key may be used from. Empty allows any address.
  allowedIps: z
    .array(
      z
        .string()
        .trim()
        .max(64)
        .refine(isRange, { error: (issue) => `${String(issue.input)} is not an IP address or CIDR range` }),
    )
    .max(20)
    .default([]),
});

export type CredentialPrincipal = Principal & { credentialId: string; user: AuthenticatedUser };

export class ApiKeyService {
  private readonly credentials: EffectRepository<McpCredentialRepository>;

  constructor(
    credentials: McpCredentialRepository,
    private readonly transactions: TransactionRepository,
  ) {
    this.credentials = effectRepository(credentials);
  }

  create(userId: string, input: z.input<typeof CreateKeySchema>) {
    return Effect.gen(this, function* () {
      const parsed = CreateKeySchema.parse(input);
      const secret = `kondis_${randomHexToken()}`;
      const digest = yield* fromPromise(() => sha256Hex(secret));
      const expiresAt = new Date(Date.now() + parsed.expiresInDays * 86_400_000);
      return yield* inTransaction(this.transactions, (transaction) =>
        Effect.gen(this, function* () {
          yield* this.credentials.lockOwner(userId, transaction);
          if ((yield* this.credentials.countActive(userId, transaction)) >= 30) {
            return yield* Effect.fail(
              new BadRequestError({ message: 'Revoke an existing connection before creating another' }),
            );
          }
          const result = yield* this.credentials.createKey(
            {
              userId,
              name: parsed.name,
              tokenHash: digest,
              scopes: [...new Set(parsed.scopes)],
              allowedIps: [...new Set(parsed.allowedIps.map((range) => range.toLowerCase()))],
              expiresAt,
            },
            transaction,
          );
          return { id: result.id, secret, expiresAt: expiresAt.toISOString() };
        }),
      );
    });
  }

  list(userId: string) {
    return Effect.gen(this, function* () {
      const credentials = yield* this.credentials.list(userId);
      return credentials.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        // OAuth connections are bound to the MCP endpoint or the REST API; keys work on both.
        resource: row.audience,
        scopes: row.scopes,
        allowedIps: row.allowed_ips,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
      }));
    });
  }

  revoke(userId: string, id: string) {
    return Effect.gen(this, function* () {
      yield* this.credentials.revoke(userId, id);
    });
  }

  /**
  The principal behind a key or OAuth access token, or undefined for an unknown, revoked or expired one. A key
  limited to IP ranges fails with ForbiddenError from any other address, including an unknown one. The caller
  records the use of the credential with RateLimitingRepository.consumeCredential.
  */
  authenticate(
    secret: string,
    audience: string,
    clientAddress?: string,
  ): Effect.Effect<CredentialPrincipal | undefined, AppError> {
    return Effect.gen(this, function* () {
      if (!/^kondis_[a-f0-9]{64}$/.test(secret)) {
        return;
      }
      const digest = yield* fromPromise(() => sha256Hex(secret));
      const row = yield* this.credentials.findActive(digest, audience);
      if (!row) {
        return;
      }
      if (!isAddressAllowed(clientAddress, row.allowed_ips)) {
        return yield* Effect.fail(new ForbiddenError({ message: 'This API key cannot be used from your IP address' }));
      }
      return {
        userId: row.id,
        credentialId: row.credential_id,
        scopes: new Set(row.scopes as Scope[]),
        user: toAuthenticatedUser(row),
      };
    });
  }
}
