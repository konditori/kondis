import { hash } from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConfigRepository } from 'src/contracts/config.repository';
import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { UserRole } from 'src/enum';
import { BadRequestError, ConflictError, ForbiddenError, TooManyRequestsError, UnauthorizedError } from 'src/errors';
import { ConsoleLogger } from 'src/logger';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { RateLimitingRepository, type RateLimitOptions } from 'src/repositories/rate-limiting.repository';
import type { SessionRepository } from 'src/repositories/session.repository';
import type { UserRepository } from 'src/repositories/user.repository';
import { AuthService } from 'src/services/auth.service';
import { newServiceDeps, newTestService } from 'test/utils';

const SETUP_TOKEN = 'setup-token';
const bucketKey = (key: string, options: RateLimitOptions) => `${options.label}:${key}`;

describe(AuthService.name, () => {
  const findByEmail = vi.fn();
  const count = vi.fn();
  const create = vi.fn();
  const createInitialAdmin = vi.fn();
  const createSession = vi.fn();
  const createTicket = vi.fn();
  const findTicket = vi.fn();
  const consumeTicket = vi.fn();
  const getOrCreateSetupToken = vi.fn();
  const verifySetupToken = vi.fn();
  const clearSetupToken = vi.fn();
  const consumeSetupBootstrap = vi.fn();
  const clearSetupTickets = vi.fn();
  const revokeSession = vi.fn();
  const consumeRateLimit = vi.fn();
  const assertRateLimitAvailable = vi.fn();
  const resetRateLimit = vi.fn();
  const emit = vi.fn();
  const withTransaction = vi.fn();

  const users = { findByEmail, count, create, createInitialAdmin } as unknown as UserRepository;
  const config: { registrationEnabled: boolean; setupToken?: string } = {
    registrationEnabled: false,
    setupToken: undefined,
  };
  const credentials = {
    createSession,
    createTicket,
    findTicket,
    consumeTicket,
    getOrCreateSetupToken,
    verifySetupToken,
    clearSetupToken,
    consumeSetupBootstrap,
    clearSetupTickets,
    revokeSession,
  } as unknown as SessionRepository;
  const rateLimiting = {
    consume: consumeRateLimit,
    assertAvailable: assertRateLimitAvailable,
    reset: resetRateLimit,
  } as unknown as RateLimitingRepository;
  const events = { emit } as never;
  const database = { withTransaction } as unknown as TransactionRepository;
  const setup = () =>
    newTestService(
      AuthService,
      [
        newServiceDeps({
          userRepository: users,
          configRepository: config as unknown as ConfigRepository,
          rateLimitingRepository: rateLimiting,
          cryptoRepository: new NodeCryptoRepository(),
          sessionRepository: credentials,
          eventRepository: events,
          databaseRepository: database,
        }),
      ],
      {
        users,
        config,
        credentials,
      },
    );
  beforeEach(() => {
    vi.clearAllMocks();
    config.registrationEnabled = false;
    config.setupToken = undefined;
    count.mockResolvedValue({ count: 0 });
    findByEmail.mockResolvedValue(undefined);
    createSession.mockResolvedValue('a'.repeat(64));
    createTicket.mockResolvedValue({ token: 'b'.repeat(64), expiresAt: new Date(Date.now() + 60_000).toISOString() });
    findTicket.mockResolvedValue({ userId: null });
    consumeTicket.mockResolvedValue({ userId: null });
    getOrCreateSetupToken.mockResolvedValue(SETUP_TOKEN);
    verifySetupToken.mockImplementation((token: string) => Promise.resolve(token === SETUP_TOKEN));
    clearSetupToken.mockResolvedValue(undefined);
    consumeSetupBootstrap.mockResolvedValue(true);
    clearSetupTickets.mockResolvedValue(undefined);
    revokeSession.mockResolvedValue(undefined);
    consumeRateLimit.mockResolvedValue(undefined);
    assertRateLimitAvailable.mockResolvedValue(undefined);
    resetRateLimit.mockResolvedValue(undefined);
    emit.mockResolvedValue(undefined);
    withTransaction.mockImplementation((callback) => callback({}));
    create.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      first_name: 'User',
      last_name: 'Test',
      role: UserRole.User,
      password_hash: 'hash',
    });
    createInitialAdmin.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      first_name: 'Admin',
      last_name: 'Test',
      role: UserRole.Admin,
      password_hash: 'hash',
    });
  });

  it('creates normalized user name parts', async () => {
    const { sut } = setup();

    const user = await sut.create('USER@example.com', '  User  ', ' Test ', 'long enough password', UserRole.User);

    expect(user).toMatchObject({ email: 'user@example.com', first_name: 'User', last_name: 'Test' });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'user@example.com', first_name: 'User', last_name: 'Test' }),
    );
  });

  it('rejects invalid account data and duplicate emails', async () => {
    const { sut } = setup();

    await expect(sut.create('invalid', 'User', 'Test', 'long enough password', UserRole.User)).rejects.toBeInstanceOf(
      BadRequestError,
    );
    findByEmail.mockResolvedValue({ id: 'existing' });
    await expect(
      sut.create('user@example.com', 'User', 'Test', 'long enough password', UserRole.User),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('logs in with valid credentials and rejects invalid credentials', async () => {
    const { sut } = setup();
    const passwordHash = await hash('long enough password', 4);
    findByEmail.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      first_name: 'User',
      last_name: 'Test',
      role: UserRole.User,
      password_hash: passwordHash,
    });

    await expect(sut.login('USER@EXAMPLE.COM', 'long enough password')).resolves.toMatchObject({
      user: { id: 'user-1', email: 'user@example.com' },
      setup: false,
      accessToken: expect.any(String),
    });
    await expect(sut.login('user@example.com', 'wrong password')).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('keeps failed logins from other clients from blocking the owner while limiting one client', async () => {
    const { sut } = setup();
    const password = 'long enough password';
    findByEmail.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      first_name: 'User',
      last_name: 'Test',
      role: UserRole.User,
      password_hash: await hash(password, 4),
    });
    const buckets = new Map<string, number>();
    const limited = () => Promise.reject(new TooManyRequestsError({ message: 'Too many', retryAfterSeconds: 1 }));
    consumeRateLimit.mockImplementation((key: string, options: RateLimitOptions) => {
      const attempts = (buckets.get(bucketKey(key, options)) ?? 0) + 1;
      buckets.set(bucketKey(key, options), attempts);
      return attempts > options.maxAttempts ? limited() : Promise.resolve();
    });
    assertRateLimitAvailable.mockImplementation((key: string, options: RateLimitOptions) =>
      (buckets.get(bucketKey(key, options)) ?? 0) >= options.maxAttempts ? limited() : Promise.resolve(),
    );
    resetRateLimit.mockImplementation((key: string, options: RateLimitOptions) => {
      buckets.delete(bucketKey(key, options));
      return Promise.resolve();
    });

    for (let client = 1; client <= 10; client += 1) {
      await expect(sut.login('USER@example.com', 'wrong password', `198.51.100.${client}`)).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
    }
    await expect(sut.login('user@example.com', password, '203.0.113.50')).resolves.toMatchObject({
      user: { id: 'user-1' },
    });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(sut.login('user@example.com', 'wrong password', 'attacker')).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
    }
    await expect(sut.login('user@example.com', 'wrong password', 'attacker')).rejects.toBeInstanceOf(
      TooManyRequestsError,
    );
    await expect(sut.login('user@example.com', password, 'attacker')).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(sut.login('user@example.com', password, '203.0.113.50')).resolves.toMatchObject({
      user: { id: 'user-1' },
    });
  });

  it('verifies the setup token before creating the first administrator', async () => {
    const { sut } = setup();

    await expect(sut.verifySetupToken('wrong-token')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(createInitialAdmin).not.toHaveBeenCalled();
    const { token } = await sut.verifySetupToken(SETUP_TOKEN);
    await expect(sut.validateSetupTicket(token)).resolves.toEqual({ valid: true });
    await expect(sut.setup('admin@example.com', 'Admin', 'Test', 'long enough password', token)).resolves.toMatchObject(
      { setup: true, user: { role: UserRole.Admin } },
    );
    expect(createInitialAdmin).toHaveBeenCalledOnce();

    createInitialAdmin.mockResolvedValueOnce(undefined);
    const { token: nextToken } = await sut.verifySetupToken(SETUP_TOKEN);
    await expect(
      sut.setup('admin@example.com', 'Admin', 'Test', 'long enough password', nextToken),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('persists a configured setup token before verifying it', async () => {
    const { sut } = setup();
    config.setupToken = SETUP_TOKEN;

    await sut.verifySetupToken(SETUP_TOKEN);

    expect(getOrCreateSetupToken).toHaveBeenCalledWith(SETUP_TOKEN);
  });

  it('rejects setup inside the transaction when a user already exists', async () => {
    const { sut } = setup();
    const transaction = { id: 'transaction' };
    withTransaction.mockImplementation((callback) => callback(transaction));
    count.mockImplementation((executor?: unknown) => Promise.resolve({ count: executor === transaction ? 1 : 0 }));

    await expect(
      sut.setup('second@example.com', 'Second', 'Admin', 'long enough password', 'valid-ticket'),
    ).rejects.toBeInstanceOf(ConflictError);

    expect(count).toHaveBeenCalledWith(transaction);
    expect(consumeTicket).not.toHaveBeenCalled();
    expect(createInitialAdmin).not.toHaveBeenCalled();
  });

  it('closes a configured setup token recreated after the first administrator exists', async () => {
    const { sut } = setup();
    config.setupToken = SETUP_TOKEN;
    count.mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 1 });

    await expect(sut.verifySetupToken(SETUP_TOKEN)).rejects.toBeInstanceOf(ConflictError);

    expect(getOrCreateSetupToken).toHaveBeenCalledWith(SETUP_TOKEN);
    expect(clearSetupToken).toHaveBeenCalledOnce();
    expect(createTicket).not.toHaveBeenCalled();
  });

  it('rejects an invalid setup ticket before starting a transaction', async () => {
    const { sut } = setup();
    findTicket.mockResolvedValueOnce(undefined);

    await expect(
      sut.setup('admin@example.com', 'Admin', 'Test', 'long enough password', 'invalid-ticket'),
    ).rejects.toBeInstanceOf(UnauthorizedError);

    expect(withTransaction).not.toHaveBeenCalled();
    expect(consumeTicket).not.toHaveBeenCalled();
  });

  it('logs the setup token only while the installation has no administrator', async () => {
    const { sut } = setup();
    const log = vi.spyOn(ConsoleLogger.prototype, 'log').mockImplementation(() => {});

    await sut.logSetupTokenIfRequired();
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toContain('Welcome to Kondis!');
    expect(log.mock.calls[0][0]).toContain(SETUP_TOKEN);
    expect(log.mock.calls[0][0]).toContain('go to the app in a web browser');
    expect(getOrCreateSetupToken).toHaveBeenCalledWith(undefined);

    count.mockResolvedValue({ count: 1 });
    await sut.logSetupTokenIfRequired();
    expect(log).toHaveBeenCalledOnce();
    expect(getOrCreateSetupToken).toHaveBeenCalledOnce();

    count.mockResolvedValue({ count: 0 });
    await sut.logSetupTokenIfRequired();
    expect(log).toHaveBeenCalledTimes(2);
    expect(getOrCreateSetupToken).toHaveBeenCalledTimes(2);
  });

  it('revokes the session and disconnects its realtime clients', async () => {
    const { sut } = setup();

    await sut.revokeSession('session-id');

    expect(revokeSession).toHaveBeenCalledWith('session-id');
    expect(emit).toHaveBeenCalledWith('SessionRevoked', 'session-id');

    emit.mockRejectedValueOnce(new Error('listener unavailable'));
    await expect(sut.revokeSession('second-session-id')).resolves.toBeUndefined();
  });

  it('disables public registration by default', async () => {
    const { sut } = setup();

    await expect(sut.register('user@example.com', 'User', 'Test', 'long enough password')).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('rate limits public registration before hashing a password', async () => {
    const { sut } = setup();
    config.registrationEnabled = true;

    await sut.register('user@example.com', 'User', 'Test', 'long enough password', '198.51.100.1');

    expect(consumeRateLimit).toHaveBeenCalledWith(
      '198.51.100.1',
      expect.objectContaining({ label: 'Registration', maxAttempts: 5 }),
    );
  });

  it('keeps login callers without a trusted address out of the per-client bucket', async () => {
    const { sut } = setup();

    await expect(sut.login('user@example.com', 'wrong password')).rejects.toBeInstanceOf(UnauthorizedError);
    expect(consumeRateLimit.mock.calls.map(([key, options]) => [key, options.label])).toEqual([
      ['user@example.com', 'Login account'],
      ['user@example.com', 'Login account failure'],
    ]);

    consumeRateLimit.mockClear();
    await expect(sut.login('user@example.com', 'wrong password', '203.0.113.7')).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
    expect(consumeRateLimit).toHaveBeenCalledWith('203.0.113.7', expect.objectContaining({ label: 'Login' }));
  });

  it('gives registration and setup callers without a trusted address a shared fallback limit', async () => {
    const { sut } = setup();
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => {});
    config.registrationEnabled = true;

    await sut.register('user@example.com', 'User', 'Test', 'long enough password');
    await sut.verifySetupToken(SETUP_TOKEN);

    expect(consumeRateLimit.mock.calls).toEqual([
      ['unidentified', expect.objectContaining({ label: 'Registration', maxAttempts: 60 })],
      ['unidentified', expect.objectContaining({ label: 'Setup token', maxAttempts: 60 })],
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('KONDIS_WEB_PROXY_SECRET'));

    consumeRateLimit.mockClear();
    await sut.verifySetupToken(SETUP_TOKEN, '203.0.113.7');
    expect(consumeRateLimit).toHaveBeenCalledWith(
      '203.0.113.7',
      expect.objectContaining({ label: 'Setup token', maxAttempts: 5 }),
    );
  });
});
