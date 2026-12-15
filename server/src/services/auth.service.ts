import { Effect } from 'effect';
import { inTransaction } from 'src/contracts/transaction.repository';
import { fromPromise, liftCause, squashCause } from 'src/effect';
import { JobStatus, UnitSystem, UserRole } from 'src/enum';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  TooManyRequestsError,
  UnauthorizedError,
  type AppError,
} from 'src/errors';
import type { McpOAuthRepository } from 'src/repositories/mcp-oauth.repository';
import type { McpOperationRepository } from 'src/repositories/mcp-operation.repository';
import type { RateLimitOptions } from 'src/repositories/rate-limiting.repository';
import type { SessionRecord } from 'src/repositories/session.repository';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import type { KondisExecutor } from 'src/types';
import { publicMediaUrl } from 'src/utils/media';
const BCRYPT_WORK_FACTOR = 12;
// Keep unknown-account logins on the same expensive comparison path so the
// response time does not reveal whether an email address is registered.
const UNKNOWN_ACCOUNT_PASSWORD_HASH = '$2b$12$q5KRFbq3UirFSlEhM7Xa.uoi96PRJvpMz4b6UPvN4clsmqB0VxfGW';
const SETUP_TOKEN_RATE_LIMIT = { label: 'Setup token', maxAttempts: 5, windowMs: 60_000 } as const;
const EVENT_TICKET_RATE_LIMIT = { label: 'Event ticket', maxAttempts: 10, windowMs: 60_000 } as const;
const LOGIN_CLIENT_RATE_LIMIT = { label: 'Login', maxAttempts: 20, windowMs: 60_000 } as const;
// Per-account login limits. The strict bucket is keyed by (email, client) and cleared on a successful login, so
// failures from other clients cannot use up the owner's allowance. The email-wide bucket counts only failed
// verifications and still caps guessing spread across many clients. Its ceiling is five times what a single client
// can produce in a window, so locking the owner out takes failures from at least five distinct client ids. That is
// the accepted trade-off between denial of service and distributed guessing.
const LOGIN_ACCOUNT_RATE_LIMIT = { label: 'Login account', maxAttempts: 10, windowMs: 5 * 60_000 } as const;
const LOGIN_ACCOUNT_FAILURE_RATE_LIMIT = {
  label: 'Login account failure',
  maxAttempts: 50,
  windowMs: 5 * 60_000,
} as const;
const REGISTRATION_CLIENT_RATE_LIMIT = { label: 'Registration', maxAttempts: 5, windowMs: 60_000 } as const;
// Callers without a trusted address cannot have a per-client bucket. Setup verification and
// registration have no per-account limit, so those callers share one instance-wide bucket with a
// much higher ceiling instead of going unlimited. Its key cannot collide with an address.
const UNIDENTIFIED_CLIENT_ID = 'unidentified';
const SETUP_TOKEN_UNIDENTIFIED_RATE_LIMIT = { ...SETUP_TOKEN_RATE_LIMIT, maxAttempts: 60 } as const;
const REGISTRATION_UNIDENTIFIED_RATE_LIMIT = { ...REGISTRATION_CLIENT_RATE_LIMIT, maxAttempts: 60 } as const;

type McpCleanupRepositories = Pick<McpOAuthRepository, 'deleteExpired'> &
  Pick<McpOperationRepository, 'deleteExpiredUploads'>;

export class AuthService extends BaseService {
  constructor(
    deps: BaseServiceDeps,
    private readonly mcpCleanup?: McpCleanupRepositories,
  ) {
    super(deps);
  }

  get registrationEnabled() {
    return this.configRepository.registrationEnabled;
  }
  setupStatus() {
    return Effect.gen(this, function* () {
      const row = yield* this.userRepository.count();
      return { setupRequired: Number(row.count) === 0 };
    });
  }
  logSetupTokenIfRequired() {
    return Effect.gen(this, function* () {
      const status = yield* this.setupStatus();
      if (status.setupRequired) {
        const setupToken = yield* this.sessionRepository.getOrCreateSetupToken(this.configRepository.setupToken);
        if (!setupToken) {
          return;
        }
        this.logger.log(`
================================================================================
Welcome to Kondis!

For initial setup, go to the app in a web browser (not mobile app)

You will need the following setup token:

  ${setupToken}

Do not share this secret token with anyone.

================================================================================
`);
      }
    });
  }
  verifySetupToken(setupToken: string, clientId?: string) {
    return Effect.gen(this, function* () {
      const status = yield* this.setupStatus();
      if (!status.setupRequired) {
        return yield* Effect.fail(new ConflictError({ message: 'Initial setup is already complete' }));
      }
      yield* this.consumeClientRateLimit(clientId, SETUP_TOKEN_RATE_LIMIT, SETUP_TOKEN_UNIDENTIFIED_RATE_LIMIT);
      if (this.configRepository.setupToken) {
        yield* this.sessionRepository.getOrCreateSetupToken(this.configRepository.setupToken);
        // The upsert recreates the bootstrap row if a concurrent setup already consumed it, so check
        // again now that it has run and close the bootstrap if the first administrator exists.
        if (!(yield* this.setupStatus()).setupRequired) {
          yield* this.sessionRepository.clearSetupToken();
          return yield* Effect.fail(new ConflictError({ message: 'Initial setup is already complete' }));
        }
      }
      if (!(yield* this.sessionRepository.verifySetupToken(setupToken))) {
        this.logger.warn('Invalid setup token supplied during initial setup verification');
        return yield* Effect.fail(new UnauthorizedError({ message: 'Invalid setup token' }));
      }
      return yield* this.sessionRepository.createTicket('initial-setup');
    });
  }
  validateSetupTicket(setupTicket: string) {
    return Effect.gen(this, function* () {
      const status = yield* this.setupStatus();
      if (!status.setupRequired || !(yield* this.sessionRepository.findTicket(setupTicket, 'initial-setup'))) {
        return yield* Effect.fail(new UnauthorizedError({ message: 'Setup verification is no longer valid' }));
      }
      return { valid: true };
    });
  }
  setup(email: string, firstName: string, lastName: string, password: string, setupTicket: string) {
    return Effect.gen(this, function* () {
      this.logger.log(`Initial account setup attempt for ${email || '<missing email>'}`);
      return yield* Effect.gen(this, function* () {
        if (!(yield* this.sessionRepository.findTicket(setupTicket, 'initial-setup'))) {
          return yield* Effect.fail(
            new UnauthorizedError({ message: 'Verify the setup token before creating the administrator account' }),
          );
        }
        const account = yield* this.normalizeAccount(email, firstName, lastName, password);
        const passwordHash = yield* this.cryptoRepository.hashPassword(password, BCRYPT_WORK_FACTOR);
        return yield* inTransaction(this.databaseRepository, (transaction) =>
          Effect.gen(this, function* () {
            if (!(yield* this.sessionRepository.consumeSetupBootstrap(transaction))) {
              return yield* Effect.fail(new ConflictError({ message: 'Initial setup is already complete' }));
            }
            // Deleting the bootstrap row serialises concurrent setups, and a row recreated by a later
            // verify can only exist after the earlier setup committed, so this count sees its user.
            const existing = yield* this.userRepository.count(transaction);
            if (Number(existing.count) !== 0) {
              return yield* Effect.fail(new ConflictError({ message: 'Initial setup is already complete' }));
            }
            if (!(yield* this.sessionRepository.consumeTicket(setupTicket, 'initial-setup', transaction))) {
              return yield* Effect.fail(
                new UnauthorizedError({ message: 'Verify the setup token before creating the administrator account' }),
              );
            }
            yield* this.sessionRepository.clearSetupTickets(transaction);
            const user = yield* this.userRepository.createInitialAdmin(
              {
                ...account,
                password_hash: passwordHash,
                role: UserRole.Admin,
              },
              transaction,
            );
            if (!user) {
              return yield* Effect.fail(new ConflictError({ message: 'Initial admin already exists' }));
            }
            this.logger.log(`Initial administrator account created for ${user.email}`);
            return yield* this.issue(user, true, transaction);
          }),
        );
      }).pipe(
        Effect.tapErrorCause((cause) =>
          Effect.sync(() => {
            const error = squashCause(cause);
            const message = error instanceof Error ? error.message : String(error);
            const stack = error instanceof Error ? error.stack : undefined;
            this.logger.error(`Initial account setup failed for ${email || '<missing email>'}: ${message}`, stack);
          }),
        ),
      );
    });
  }
  login(email: string, password: string, clientId?: string) {
    return Effect.gen(this, function* () {
      const normalizedEmail = email.toLowerCase();
      // Without a trusted address there is no per-client bucket; the per-account limit still applies.
      if (clientId) {
        yield* this.consumeRateLimit(clientId, LOGIN_CLIENT_RATE_LIMIT);
      }
      // Without a client id, fall back to an email-only bucket with the same limit.
      const accountKey = clientId ? `${normalizedEmail}\u{0}${clientId}` : normalizedEmail;
      yield* this.consumeRateLimit(accountKey, LOGIN_ACCOUNT_RATE_LIMIT);
      yield* this.rateLimitingRepository
        .assertAvailable(normalizedEmail, LOGIN_ACCOUNT_FAILURE_RATE_LIMIT)
        .pipe(liftCause(TooManyRequestsError));
      const user = yield* this.userRepository.findByEmail(normalizedEmail);
      const isValid = yield* this.cryptoRepository.comparePassword(
        password,
        user?.password_hash ?? UNKNOWN_ACCOUNT_PASSWORD_HASH,
      );
      if (!user || !isValid) {
        yield* this.consumeRateLimit(normalizedEmail, LOGIN_ACCOUNT_FAILURE_RATE_LIMIT);
        return yield* Effect.fail(new UnauthorizedError({ message: 'Invalid email or password' }));
      }
      yield* this.rateLimitingRepository.reset(accountKey, LOGIN_ACCOUNT_RATE_LIMIT);
      return yield* this.issue(user, false);
    });
  }
  register(email: string, firstName: string, lastName: string, password: string, clientId?: string) {
    return Effect.gen(this, function* () {
      if (!this.configRepository.registrationEnabled) {
        return yield* Effect.fail(new ForbiddenError({ message: 'Public registration is disabled' }));
      }
      yield* this.consumeClientRateLimit(
        clientId,
        REGISTRATION_CLIENT_RATE_LIMIT,
        REGISTRATION_UNIDENTIFIED_RATE_LIMIT,
      );
      this.logger.log(`Creating public user account for ${email}`);
      return yield* Effect.gen(this, function* () {
        const account = yield* this.normalizeAccount(email, firstName, lastName, password);
        const passwordHash = yield* this.cryptoRepository.hashPassword(password, BCRYPT_WORK_FACTOR);
        return yield* inTransaction(this.databaseRepository, (transaction) =>
          Effect.gen(this, function* () {
            if (yield* this.userRepository.findByEmail(account.email, transaction)) {
              return yield* Effect.fail(new ConflictError({ message: 'Email is already in use' }));
            }
            const user = yield* this.userRepository.create(
              { ...account, password_hash: passwordHash, role: UserRole.User },
              transaction,
            );
            this.logger.log(`Public user account created for ${user.email} (${user.id})`);
            return yield* this.issue(user, false, transaction);
          }),
        );
      }).pipe(
        Effect.tapErrorCause((cause) =>
          Effect.sync(() => {
            const error = squashCause(cause);
            const message = error instanceof Error ? error.message : String(error);
            this.logger.warn(`Public user account creation failed for ${email}: ${message}`);
          }),
        ),
      );
    });
  }
  createActivityEventsTicket(userId: string, sessionId: string) {
    return Effect.gen(this, function* () {
      yield* this.consumeRateLimit(`activity:${sessionId}`, EVENT_TICKET_RATE_LIMIT);
      return yield* this.sessionRepository.createTicket('activity-events', userId, sessionId);
    });
  }
  createJobEventsTicket(userId: string, sessionId: string) {
    return Effect.gen(this, function* () {
      yield* this.consumeRateLimit(`job:${sessionId}`, EVENT_TICKET_RATE_LIMIT);
      return yield* this.sessionRepository.createTicket('job-events', userId, sessionId);
    });
  }
  revokeSession(sessionId: string) {
    return Effect.gen(this, function* () {
      yield* this.sessionRepository.revokeSession(sessionId);
      yield* Effect.gen(this, function* () {
        yield* this.eventRepository.emit('SessionRevoked', sessionId);
      }).pipe(
        Effect.catchAllCause((cause) =>
          Effect.sync(() => {
            const error = squashCause(cause);
            this.logger.warn(
              `Session ${sessionId} was revoked but realtime clients could not be notified: ${error instanceof Error ? error.message : String(error)}`,
            );
          }),
        ),
      );
    });
  }
  handleCredentialCleanup(): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      yield* Effect.all(
        [
          this.sessionRepository.deleteExpired(),
          fromPromise(async () => this.mcpCleanup?.deleteExpired()),
          fromPromise(async () => this.mcpCleanup?.deleteExpiredUploads()),
        ],
        { concurrency: 'unbounded' },
      );
      return JobStatus.Success;
    });
  }
  create(email: string, firstName: string, lastName: string, password: string, role: UserRole) {
    return Effect.gen(this, function* () {
      const account = yield* this.normalizeAccount(email, firstName, lastName, password);
      if (yield* this.userRepository.findByEmail(account.email)) {
        return yield* Effect.fail(new ConflictError({ message: 'Email is already in use' }));
      }
      const passwordHash = yield* this.cryptoRepository.hashPassword(password, BCRYPT_WORK_FACTOR);
      const user = yield* this.userRepository.create({
        ...account,
        password_hash: passwordHash,
        role,
      });
      return user;
    });
  }

  // Used by the immutable public demo. Keeping this at the auth boundary means
  // provisioning never needs to reach into the session repository directly.
  createSessionRecord(record: SessionRecord): Effect.Effect<void, AppError> {
    return this.sessionRepository.createSessionRecord(record);
  }

  private normalizeAccount(email: string, firstName: string, lastName: string, password: string) {
    if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 10 || !firstName.trim() || !lastName.trim()) {
      return Effect.fail(
        new BadRequestError({
          message: 'Use a first name, last name, valid email, and password of at least 10 characters',
        }),
      );
    }
    return Effect.succeed({ email: email.toLowerCase(), first_name: firstName.trim(), last_name: lastName.trim() });
  }

  private issue(
    user: { id: string; role: UserRole; email: string; first_name: string; last_name: string },
    setup: boolean,
    executor?: KondisExecutor,
  ) {
    return Effect.gen(this, function* () {
      return {
        accessToken: yield* this.sessionRepository.createSession(user.id, executor),
        setup,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          role: user.role,
          avatarUrl:
            'avatar_path' in user && typeof user.avatar_path === 'string'
              ? publicMediaUrl(this.mediaBaseUrl, user.avatar_path, `/api/v1/users/${user.id}/avatar`)
              : null,
          unitSystem:
            'unit_system' in user && user.unit_system === UnitSystem.Imperial ? UnitSystem.Imperial : UnitSystem.Metric,
        },
      };
    });
  }

  private consumeRateLimit(key: string, options: RateLimitOptions) {
    return this.rateLimitingRepository.consume(key, options).pipe(liftCause(TooManyRequestsError));
  }
  private consumeClientRateLimit(
    clientId: string | undefined,
    perClient: RateLimitOptions,
    unidentified: RateLimitOptions,
  ) {
    if (clientId) {
      return this.consumeRateLimit(clientId, perClient);
    }
    this.logger.warn(
      `${perClient.label} request without a trusted client address; using the shared instance-wide limit. ` +
        'Set KONDIS_WEB_PROXY_SECRET on the web and API services, and check the proxy settings.',
    );
    return this.consumeRateLimit(UNIDENTIFIED_CLIENT_ID, unidentified);
  }
}
