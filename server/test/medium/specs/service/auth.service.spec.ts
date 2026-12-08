import { hash } from 'bcrypt';
import type { ConfigRepository } from 'src/contracts/config.repository';
import { type PromiseService, promiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { UserRole } from 'src/enum';
import { ConflictError, TooManyRequestsError, UnauthorizedError } from 'src/errors';
import { DatabaseRepository } from 'src/repositories/database.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';
import { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import { SessionRepository } from 'src/repositories/session.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { AuthService } from 'src/services/auth.service';
import type { KondisDatabase } from 'src/types';

import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

describe(AuthService.name, () => {
  let db: KondisDatabase;
  let credentials: SessionRepository;
  let users: UserRepository;
  let sut: PromiseService<AuthService>;

  beforeAll(() => {
    db = createMediumTestDatabase();
    credentials = new SessionRepository(db);
    users = new UserRepository(db);
    sut = promiseService(
      new AuthService(
        newServiceDeps({
          userRepository: users,
          rateLimitingRepository: new RateLimitingRepository(db),
          cryptoRepository: new NodeCryptoRepository(),
          sessionRepository: credentials,
          eventRepository: { emit: () => Promise.resolve() } as never,
          databaseRepository: new DatabaseRepository(db),
        }),
      ),
    );
  });

  beforeEach(() => resetMediumTestDatabase(db));
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = () => ({ sut });

  const ENV_SETUP_TOKEN = 'medium-env-setup-token-'.padEnd(48, 'x');

  // An AuthService in KONDIS_SETUP_TOKEN mode whose rate-limit step can run a callback, which lets a
  // test commit another request in the gap between verify's user count and its bootstrap upsert.
  const setupEnvTokenService = () => {
    const rateLimiting = new RateLimitingRepository(db);
    const hooks: { beforeRateLimit?: () => Promise<unknown> } = {};
    const consume: RateLimitingRepository['consume'] = async (...args) => {
      const hook = hooks.beforeRateLimit;
      hooks.beforeRateLimit = undefined;
      await hook?.();
      return rateLimiting.consume(...args);
    };
    const envSut = promiseService(
      new AuthService(
        newServiceDeps({
          userRepository: users,
          configRepository: { setupToken: ENV_SETUP_TOKEN } as unknown as ConfigRepository,
          rateLimitingRepository: { consume } as unknown as RateLimitingRepository,
          cryptoRepository: new NodeCryptoRepository(),
          sessionRepository: credentials,
          eventRepository: { emit: () => Promise.resolve() } as never,
          databaseRepository: new DatabaseRepository(db),
        }),
      ),
    );
    return { envSut, hooks };
  };

  const countRows = async (table: 'auth_bootstrap' | 'auth_ticket' | 'user') => {
    const row = await db
      .selectFrom(table)
      .select(({ fn }) => fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow();
    return Number(row.count);
  };

  const createLoginUser = async (password: string) => {
    const email = `login-${crypto.randomUUID()}@example.com`;
    const user = await sut.create(email, 'Medium', 'User', password, UserRole.User);
    // A low bcrypt cost keeps the many login attempts below fast.
    await db
      .updateTable('user')
      .set({ password_hash: await hash(password, 4) })
      .where('id', '=', user.id)
      .execute();
    return email;
  };

  it('creates a user and authenticates with a normalized email', async () => {
    const { sut } = setup();
    const email = `auth-${crypto.randomUUID()}@example.com`;

    const user = await sut.create(
      email.toUpperCase(),
      '  Medium',
      'User  ',
      'a sufficiently long password',
      UserRole.User,
    );
    const token = await sut.login(email, 'a sufficiently long password');

    expect(user).toMatchObject({ email, first_name: 'Medium', last_name: 'User', role: UserRole.User });
    expect(token).toMatchObject({
      setup: false,
      user: { id: user.id, email, firstName: 'Medium', lastName: 'User', role: UserRole.User },
    });
    expect(token.accessToken).toEqual(expect.any(String));
  });

  it('rejects duplicate accounts and invalid credentials', async () => {
    const { sut } = setup();
    const email = `auth-${crypto.randomUUID()}@example.com`;
    await sut.create(email, 'Medium', 'User', 'a sufficiently long password', UserRole.User);

    await expect(
      sut.create(email.toUpperCase(), 'Another', 'User', 'a sufficiently long password', UserRole.User),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(sut.login(email, 'wrong password')).rejects.toThrow('Invalid email or password');
    await expect(sut.login(`missing-${email}`, 'a sufficiently long password')).rejects.toThrow(
      'Invalid email or password',
    );
  });

  it('reports whether initial setup is required', async () => {
    const { sut } = setup();
    const countResult = await users.count();
    const countBefore = Number(countResult.count);
    const before = await sut.setupStatus();
    await sut.create(
      `setup-${crypto.randomUUID()}@example.com`,
      'Medium',
      'User',
      'a sufficiently long password',
      UserRole.User,
    );
    const after = await sut.setupStatus();

    expect(before.setupRequired).toBe(countBefore === 0);
    expect(after.setupRequired).toBe(false);
  });

  it('rejects an invalid setup token and creates the first administrator with a valid one', async () => {
    const { sut } = setup();
    await db.deleteFrom('user').execute();

    await expect(sut.verifySetupToken('invalid-medium-token')).rejects.toBeInstanceOf(UnauthorizedError);

    const setupToken = await credentials.getOrCreateSetupToken();
    const ticket = await sut.verifySetupToken(setupToken!);
    const secondTicket = await sut.verifySetupToken(setupToken!);
    const attempts = await Promise.allSettled([
      sut.setup(
        `admin-${crypto.randomUUID()}@example.com`,
        'Medium',
        'Admin',
        'a sufficiently long password',
        ticket.token,
      ),
      sut.setup(
        `second-admin-${crypto.randomUUID()}@example.com`,
        'Second',
        'Admin',
        'a sufficiently long password',
        secondTicket.token,
      ),
    ]);
    const successes = attempts.filter((attempt) => attempt.status === 'fulfilled');

    expect(successes).toHaveLength(1);
    expect(successes[0]).toMatchObject({ value: { setup: true, user: { role: 'admin' } } });
    await expect(sut.setupStatus()).resolves.toEqual({ setupRequired: false });
  });

  it('rejects setup with a valid ticket once a user exists', async () => {
    const { envSut } = setupEnvTokenService();
    await db.deleteFrom('user').execute();
    const ownerTicket = await envSut.verifySetupToken(ENV_SETUP_TOKEN);
    await envSut.setup('owner@example.com', 'Owner', 'Admin', 'a sufficiently long password', ownerTicket.token);

    // Recreate the state a raced verify used to leave behind: a bootstrap row and a fresh ticket.
    await credentials.getOrCreateSetupToken(ENV_SETUP_TOKEN);
    const lateTicket = await credentials.createTicket('initial-setup');

    await expect(
      envSut.setup('late@example.com', 'Late', 'Admin', 'a sufficiently long password', lateTicket.token),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(db.selectFrom('user').select(['email', 'role']).execute()).resolves.toEqual([
      { email: 'owner@example.com', role: UserRole.Admin },
    ]);
  });

  it('does not recreate the bootstrap when a verify races the first setup', async () => {
    const { envSut, hooks } = setupEnvTokenService();
    await db.deleteFrom('user').execute();
    const ownerTicket = await envSut.verifySetupToken(ENV_SETUP_TOKEN);

    // The owner's setup commits after the racing verify has counted zero users.
    hooks.beforeRateLimit = () =>
      envSut.setup('owner@example.com', 'Owner', 'Admin', 'a sufficiently long password', ownerTicket.token);

    await expect(envSut.verifySetupToken(ENV_SETUP_TOKEN)).rejects.toBeInstanceOf(ConflictError);
    await expect(countRows('user')).resolves.toBe(1);
    await expect(countRows('auth_bootstrap')).resolves.toBe(0);
    await expect(countRows('auth_ticket')).resolves.toBe(0);
    await expect(envSut.verifySetupToken(ENV_SETUP_TOKEN)).rejects.toBeInstanceOf(ConflictError);
    await expect(countRows('auth_bootstrap')).resolves.toBe(0);
  });

  it('does not let failed logins from other clients block the owner', async () => {
    const password = 'a sufficiently long password';
    const email = await createLoginUser(password);

    for (let client = 1; client <= 10; client += 1) {
      await expect(sut.login(email.toUpperCase(), 'wrong password', `198.51.100.${client}`)).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
    }

    await expect(sut.login(email, password, '203.0.113.50')).resolves.toMatchObject({ user: { email } });
  });

  it('limits repeated failed logins from one client and clears its count on success', async () => {
    const password = 'a sufficiently long password';
    const email = await createLoginUser(password);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(sut.login(email, 'wrong password', 'client-a')).rejects.toBeInstanceOf(UnauthorizedError);
    }
    await expect(sut.login(email, 'wrong password', 'client-a')).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(sut.login(email, password, 'client-a')).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(sut.login(email, password, 'client-b')).resolves.toMatchObject({ user: { email } });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(sut.login(email, 'wrong password', 'client-c')).rejects.toBeInstanceOf(UnauthorizedError);
    }
    await expect(sut.login(email, password, 'client-c')).resolves.toMatchObject({ user: { email } });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(sut.login(email, 'wrong password', 'client-c')).rejects.toBeInstanceOf(UnauthorizedError);
    }
    await expect(sut.login(email, 'wrong password', 'client-c')).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('caps failed logins for one account across many clients', async () => {
    const password = 'a sufficiently long password';
    const email = await createLoginUser(password);

    for (let client = 1; client <= 50; client += 1) {
      await expect(sut.login(email, 'wrong password', `client-${client}`)).rejects.toBeInstanceOf(UnauthorizedError);
    }

    await expect(sut.login(email, password, 'client-fresh')).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('falls back to an email-only account limit without a client id', async () => {
    const password = 'a sufficiently long password';
    const email = await createLoginUser(password);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(sut.login(email, 'wrong password', '')).rejects.toBeInstanceOf(UnauthorizedError);
    }

    await expect(sut.login(email, password, '')).rejects.toBeInstanceOf(TooManyRequestsError);
  });
});
