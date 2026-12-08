import { sql } from 'kysely';
import { TooManyRequestsError } from 'src/errors';
import { Logger } from 'src/logger';
import type { KondisDatabase } from 'src/types';

export type RateLimitOptions = {
  label: string;
  maxAttempts: number;
  windowMs: number;
};

export class RateLimitingRepository {
  private readonly logger = new Logger(RateLimitingRepository.name);

  constructor(private readonly db: KondisDatabase) {}

  async consume(clientId: string, options: RateLimitOptions, now = Date.now()): Promise<void> {
    const { key, identifierHash } = await this.bucketKey(clientId, options);
    const windowStartedAt = new Date(now);
    const resetBefore = new Date(now - options.windowMs);
    const result = await sql<{ attempts: number; window_started_at: Date }>`
      INSERT INTO auth_rate_limit (key, attempts, window_started_at)
      VALUES (${key}, 1, ${windowStartedAt})
      ON CONFLICT (key) DO UPDATE SET
        attempts = CASE
          WHEN auth_rate_limit.window_started_at <= ${resetBefore} THEN 1
          ELSE auth_rate_limit.attempts + 1
        END,
        window_started_at = CASE
          WHEN auth_rate_limit.window_started_at <= ${resetBefore} THEN ${windowStartedAt}
          ELSE auth_rate_limit.window_started_at
        END
      RETURNING attempts, window_started_at
    `.execute(this.db);
    const attempt = result.rows[0]!;
    if (attempt.attempts <= options.maxAttempts) {
      return;
    }

    this.reject(identifierHash, options, attempt.window_started_at, now);
  }

  // Rejects when the bucket has already used its allowance, without counting this call as an attempt.
  async assertAvailable(clientId: string, options: RateLimitOptions, now = Date.now()): Promise<void> {
    const { key, identifierHash } = await this.bucketKey(clientId, options);
    const result = await sql<{ attempts: number; window_started_at: Date }>`
      SELECT attempts, window_started_at FROM auth_rate_limit
      WHERE key = ${key} AND window_started_at > ${new Date(now - options.windowMs)}
    `.execute(this.db);
    const attempt = result.rows[0];
    if (!attempt || attempt.attempts < options.maxAttempts) {
      return;
    }

    this.reject(identifierHash, options, attempt.window_started_at, now);
  }

  async reset(clientId: string, options: RateLimitOptions): Promise<void> {
    const { key } = await this.bucketKey(clientId, options);
    await sql`DELETE FROM auth_rate_limit WHERE key = ${key}`.execute(this.db);
  }

  private async bucketKey(clientId: string, options: RateLimitOptions) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clientId));
    const identifierHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return { key: `${options.label}:${identifierHash}`, identifierHash };
  }

  private reject(identifierHash: string, options: RateLimitOptions, windowStartedAt: Date, now: number): never {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((options.windowMs - (now - new Date(windowStartedAt).getTime())) / 1000),
    );
    this.logger.warn(
      `${options.label} rate limit exceeded for client ${identifierHash.slice(0, 12)}; retry allowed in ${retryAfterSeconds} seconds`,
    );
    throw new TooManyRequestsError({
      message: `Too many ${options.label.toLowerCase()} attempts. Try again in ${retryAfterSeconds} seconds.`,
      retryAfterSeconds,
    });
  }
}
