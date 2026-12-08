import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { toHttpError, TooManyRequestsError } from 'src/errors';
import { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import type { KondisDatabase } from 'src/types';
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
});
