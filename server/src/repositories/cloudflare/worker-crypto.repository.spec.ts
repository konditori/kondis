import { compare, hash } from 'bcrypt';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkerCryptoRepository } from 'src/repositories/cloudflare/worker-crypto.repository';

describe('Cloudflare crypto adapter', () => {
  const sut = new WorkerCryptoRepository();

  afterEach(() => vi.restoreAllMocks());

  it('emits bcrypt hashes in the persisted $2b$ format', async () => {
    const passwordHash = await sut.hashPassword('long enough password', 4);

    expect(passwordHash).toMatch(/^\$2b\$04\$[./A-Za-z0-9]{53}$/);
    await expect(sut.comparePassword('long enough password', passwordHash)).resolves.toBe(true);
    await expect(sut.comparePassword('wrong password', passwordHash)).resolves.toBe(false);
  });

  it('verifies hashes produced by the existing native bcrypt adapter', async () => {
    const passwordHash = await hash('long enough password', 4);

    await expect(sut.comparePassword('long enough password', passwordHash)).resolves.toBe(true);
    await expect(sut.comparePassword('wrong password', passwordHash)).resolves.toBe(false);
  });

  it.each([
    ['of 72 bytes', 'a'.repeat(72)],
    ['longer than bcrypt reads', 'long '.repeat(40)],
    ['with characters outside ASCII', 'lösenord 密码 пароль 🏃‍♀️'],
    ['cut in the middle of a character', `${'a'.repeat(71)}ö and more`],
  ])('agrees with the native adapter on a password %s', async (_, password) => {
    await expect(sut.comparePassword(password, await hash(password, 4))).resolves.toBe(true);
    await expect(compare(password, await sut.hashPassword(password, 4))).resolves.toBe(true);
    await expect(sut.comparePassword(`x${password}`, await hash(password, 4))).resolves.toBe(false);
  });

  // Fails when patches/bcrypt-ts@8.0.1.patch is lost, for example with a new version of the package.
  it.each([
    ['checking', async () => sut.comparePassword('long enough password', await hash('long enough password', 8))],
    ['hashing', () => sut.hashPassword('long enough password', 8)],
  ])('lets other requests in every few milliseconds while %s a password', async (_, run) => {
    let now = 0;
    // One millisecond per round, of which there are 256.
    vi.spyOn(Date, 'now').mockImplementation(() => now++);
    const setTimeout = vi.spyOn(globalThis, 'setTimeout');

    await run();

    const pauses = setTimeout.mock.calls.filter(([, delay]) => delay === 0);
    expect(pauses.length).toBeGreaterThanOrEqual(256 / 10);
  });
});
