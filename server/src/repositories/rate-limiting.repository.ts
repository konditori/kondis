import { sql } from 'kysely';
import { TooManyRequestsError } from 'src/errors';
import { Logger } from 'src/logger';
import type { KondisDatabase } from 'src/types';

export type RateLimitOptions = {
  label: string;
  maxAttempts: number;
  windowMs: number;
};

export type RateLimitBucket = { clientId: string; options: RateLimitOptions };
type Attempt = { attempts: number; window_started_at: Date };

const CREDENTIAL_TOUCH_INTERVAL_MS = 60_000;

// Counts an attempt in a bucket that already has a row, or starts its next window.
const countAttempt = (options: RateLimitOptions, now: number) => {
  const windowStartedAt = new Date(now);
  const resetBefore = new Date(now - options.windowMs);
  return sql`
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
  `;
};

export class RateLimitingRepository {
  private readonly logger = new Logger(RateLimitingRepository.name);

  constructor(private readonly db: KondisDatabase) {}

  async consume(clientId: string, options: RateLimitOptions, now = Date.now()): Promise<void> {
    const { key, identifierHash } = await this.bucketKey(clientId, options);
    const result = await sql<Attempt>`
      INSERT INTO auth_rate_limit (key, attempts, window_started_at)
      VALUES (${key}, 1, ${new Date(now)})
      ${countAttempt(options, now)}
    `.execute(this.db);
    this.assertWithin(result.rows[0]!, identifierHash, options, now);
  }

  /**
  Counts one request made with an API key or OAuth token in two buckets, the second only when the first has room,
  and records when the credential was last used, to the minute. `credentialId` is null for the demo user.

  This runs before every such request, so it is one statement that does not wait for the disk. A crash can forget
  the last moments of these counts. Requests of one user lock the buckets in the order given, so callers that share
  a bucket must agree on the order.
  */
  async consumeCredential(
    credentialId: string | null,
    first: RateLimitBucket,
    second: RateLimitBucket,
    now = Date.now(),
  ): Promise<void> {
    const [firstKey, secondKey] = await Promise.all(
      [first, second].map(({ clientId, options }) => this.bucketKey(clientId, options)),
    );
    const usedAt = new Date(now);
    const result = await sql<Attempt>`
      WITH setting AS MATERIALIZED (
        SELECT set_config('synchronous_commit', 'off', true)
      ), used AS (
        UPDATE mcp_credential SET last_used_at = ${usedAt}
        WHERE id = ${credentialId}
          AND (last_used_at IS NULL OR last_used_at <= ${new Date(now - CREDENTIAL_TOUCH_INTERVAL_MS)})
      ), first AS (
        INSERT INTO auth_rate_limit (key, attempts, window_started_at)
        SELECT ${firstKey.key}::text, 1, ${usedAt}::timestamptz FROM setting
        ${countAttempt(first.options, now)}
      ), second AS (
        INSERT INTO auth_rate_limit (key, attempts, window_started_at)
        SELECT ${secondKey.key}::text, 1, ${usedAt}::timestamptz FROM first
        WHERE first.attempts <= ${first.options.maxAttempts}
        ${countAttempt(second.options, now)}
      )
      SELECT 1 AS position, attempts, window_started_at FROM first
      UNION ALL
      SELECT 2, attempts, window_started_at FROM second
      ORDER BY position
    `.execute(this.db);
    this.assertWithin(result.rows[0], firstKey.identifierHash, first.options, now);
    this.assertWithin(result.rows[1], secondKey.identifierHash, second.options, now);
  }

  // Rejects when the bucket has already used its allowance, without counting this call as an attempt.
  async assertAvailable(clientId: string, options: RateLimitOptions, now = Date.now()): Promise<void> {
    const { key, identifierHash } = await this.bucketKey(clientId, options);
    const result = await sql<Attempt>`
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

  private assertWithin(attempt: Attempt, identifierHash: string, options: RateLimitOptions, now: number): void {
    if (attempt.attempts > options.maxAttempts) {
      this.reject(identifierHash, options, attempt.window_started_at, now);
    }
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
