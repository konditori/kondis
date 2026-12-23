import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { toHttpError, TooManyRequestsError } from 'src/errors';
import { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import type { KondisDatabase } from 'src/types';
import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';

describe(RateLimitingRepository.name, () => {
  const options = { label: 'Setup token', maxAttempts: 5, windowMs: 60_000 } as const;
  let db: KondisDatabase;
  let sut: RateLimitingRepository;

  beforeAll(() => {
    db = createMediumTestDatabase();
    sut = new RateLimitingRepository(db);
  });
  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  it('allows the configured attempts and rejects the next one', async () => {
    for (let attempt = 0; attempt < options.maxAttempts; attempt += 1) {
      await expect(sut.consume('client-1', options, 1000)).resolves.toBeUndefined();
    }

    await expect(sut.consume('client-1', options, 1000)).rejects.toBeInstanceOf(TooManyRequestsError);
    try {
      await sut.consume('client-1', options, 1000);
    } catch (error) {
      const response = toHttpError(error as TooManyRequestsError);
      expect(response.status).toBe(429);
      expect(response.message).toContain('Try again in 60 seconds.');
      expect(response.headers).toEqual({ 'Retry-After': '60' });
    }
  });

  it('keeps quotas separate for different clients', async () => {
    for (let attempt = 0; attempt < options.maxAttempts; attempt += 1) {
      await sut.consume('client-1', options, 1000);
    }

    await expect(sut.consume('client-2', options, 1000)).resolves.toBeUndefined();
    await expect(sut.consume('client-1', options, 1000)).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('allows attempts again after the configured window expires', async () => {
    for (let attempt = 0; attempt < options.maxAttempts; attempt += 1) {
      await sut.consume('client-1', options, 1000);
    }
    await expect(sut.consume('client-1', options, 1000)).rejects.toBeInstanceOf(TooManyRequestsError);

    await expect(sut.consume('client-1', options, 61_000)).resolves.toBeUndefined();
  });

  it('checks availability without counting an attempt', async () => {
    for (let attempt = 0; attempt < options.maxAttempts - 1; attempt += 1) {
      await sut.consume('client-1', options, 1000);
    }

    await expect(sut.assertAvailable('client-1', options, 1000)).resolves.toBeUndefined();
    await expect(sut.assertAvailable('client-1', options, 1000)).resolves.toBeUndefined();
    await sut.consume('client-1', options, 1000);
    await expect(sut.assertAvailable('client-1', options, 1000)).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(sut.assertAvailable('client-1', options, 61_000)).resolves.toBeUndefined();
  });

  it('clears a bucket on reset', async () => {
    for (let attempt = 0; attempt < options.maxAttempts; attempt += 1) {
      await sut.consume('client-1', options, 1000);
    }

    await sut.reset('client-1', options);

    await expect(sut.consume('client-1', options, 1000)).resolves.toBeUndefined();
  });

  describe('consumeCredential', () => {
    const now = Date.parse('2026-10-01T12:00:00Z');
    const credentialOptions = { label: 'ApiCredential', maxAttempts: 2, windowMs: 60_000 };
    const userOptions = { label: 'ApiCredentialUser', maxAttempts: 3, windowMs: 60_000 };
    let userId: string;

    const newCredential = async () => {
      const { id } = await db
        .insertInto('mcp_credential')
        .values({
          user_id: userId,
          name: 'Key',
          kind: 'key',
          token_hash: crypto.randomUUID(),
          refresh_hash: null,
          client_id: null,
          audience: null,
          scopes: ['profile:read'],
          allowed_ips: [],
          expires_at: new Date(now + 86_400_000),
          refresh_expires_at: null,
          revoked_at: null,
          last_used_at: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return id;
    };
    const use = (id: string, at = now) =>
      sut.consumeCredential(
        id,
        { clientId: id, options: credentialOptions },
        { clientId: userId, options: userOptions },
        at,
      );
    const lastUsedAt = async (id: string) => {
      const row = await db
        .selectFrom('mcp_credential')
        .select('last_used_at')
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      return row.last_used_at && new Date(row.last_used_at).getTime();
    };

    beforeEach(async () => {
      const user = await createMediumFactory(db).newUser();
      userId = user.id;
    });

    it('enforces the limit of each credential and the one its user shares between them', async () => {
      const first = await newCredential();
      const second = await newCredential();
      await use(first);
      await use(first);
      await expect(use(first)).rejects.toThrow('Too many apicredential attempts. Try again in 60 seconds.');

      await use(second);
      await expect(use(second)).rejects.toThrow('Too many apicredentialuser attempts. Try again in 60 seconds.');

      await expect(use(first, now + 59_000)).rejects.toThrow('Try again in 1 seconds.');
      await expect(use(first, now + 60_000)).resolves.toBeUndefined();
    });

    it('does not charge the user for requests the credential limit refused', async () => {
      const id = await newCredential();
      await use(id);
      await use(id);
      await expect(use(id)).rejects.toBeInstanceOf(TooManyRequestsError);
      await expect(use(id)).rejects.toBeInstanceOf(TooManyRequestsError);

      const rows = await db.selectFrom('auth_rate_limit').select('attempts').orderBy('key').execute();
      // `ApiCredential:…` sorts before `ApiCredentialUser:…`.
      expect(rows.map(({ attempts }) => attempts)).toEqual([4, 2]);
    });

    it('counts the same buckets as consume', async () => {
      const id = await newCredential();
      await sut.consume(id, credentialOptions, now);
      await use(id);

      await expect(use(id)).rejects.toBeInstanceOf(TooManyRequestsError);
      await expect(sut.consume(id, credentialOptions, now)).rejects.toBeInstanceOf(TooManyRequestsError);
    });

    it('lets no more than the limit through when requests arrive together', async () => {
      const first = await newCredential();
      const second = await newCredential();

      const results = await Promise.allSettled(
        Array.from({ length: 40 }, (_, index) => use(index % 2 ? first : second)),
      );

      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(3);
      for (const result of results) {
        expect(result.status === 'fulfilled' || result.reason instanceof TooManyRequestsError).toBe(true);
      }
    });

    it('records the last use to the minute, also of refused requests, and only of the credential used', async () => {
      const id = await newCredential();
      const other = await newCredential();
      await use(id);
      await expect(lastUsedAt(id)).resolves.toBe(now);
      await use(id, now + 59_999);
      await expect(lastUsedAt(id)).resolves.toBe(now);
      await use(id, now + 60_000);
      await expect(lastUsedAt(id)).resolves.toBe(now + 60_000);
      await use(id, now + 60_001);
      await expect(use(id, now + 120_000 - 1)).rejects.toBeInstanceOf(TooManyRequestsError);
      await expect(lastUsedAt(id)).resolves.toBe(now + 60_000);
      await expect(lastUsedAt(other)).resolves.toBeNull();
    });

    it('waits for the disk again after the statement', async () => {
      const id = await newCredential();
      await db.connection().execute(async (connection) => {
        await new RateLimitingRepository(connection).consumeCredential(
          id,
          { clientId: id, options: credentialOptions },
          { clientId: userId, options: userOptions },
        );
        const { rows } = await sql<{ synchronous_commit: string }>`SHOW synchronous_commit`.execute(connection);
        expect(rows).toEqual([{ synchronous_commit: 'on' }]);
      });
    });
  });
});
