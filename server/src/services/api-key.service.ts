import { Effect } from 'effect';
import { inTransaction, type TransactionRepository } from 'src/contracts/transaction.repository';
import { effectRepository, fromPromise, type EffectRepository } from 'src/effect';
import { BadRequestError, type AppError } from 'src/errors';
import { hash, ScopeSchema, token, type Principal, type Scope } from 'src/mcp/context';
import type { McpCredentialRepository } from 'src/repositories/mcp-credential.repository';
import { z } from 'zod';

export const CreateKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(ScopeSchema).min(1).max(5),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});

export class ApiKeyService {
  private readonly credentials: EffectRepository<McpCredentialRepository>;

  constructor(
    credentials: McpCredentialRepository,
    private readonly transactions: TransactionRepository,
  ) {
    this.credentials = effectRepository(credentials);
  }

  create(userId: string, input: z.infer<typeof CreateKeySchema>) {
    return Effect.gen(this, function* () {
      const parsed = CreateKeySchema.parse(input);
      const secret = `kondis_${token()}`;
      const digest = yield* fromPromise(() => hash(secret));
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
            { userId, name: parsed.name, tokenHash: digest, scopes: [...new Set(parsed.scopes)], expiresAt },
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

  authenticate(secret: string, audience: string): Effect.Effect<Principal | undefined, AppError> {
    return Effect.gen(this, function* () {
      if (!/^kondis_[a-f0-9]{64}$/.test(secret)) {
        return;
      }
      const digest = yield* fromPromise(() => hash(secret));
      const row = yield* this.credentials.authenticate(digest, audience);
      return row && { userId: row.user_id, credentialId: row.id, scopes: new Set(row.scopes as Scope[]) };
    });
  }
}
