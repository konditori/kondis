import { compare, hash } from 'bcrypt-ts/browser';

import { CryptoRepository } from 'src/contracts/crypto.repository';

const bytesToBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

// A password takes about 600 ms of JavaScript on the thread that also answers every other request. bcrypt-ts pauses
// now and then to let those in. patches/bcrypt-ts@8.0.1.patch makes it pause every 5 ms instead of every 100 ms, with
// setTimeout(…, 0): without the 0, which the package leaves out, each pause lasts several milliseconds in workerd.
export class WorkerCryptoRepository extends CryptoRepository {
  comparePassword(password: string, passwordHash: string): Promise<boolean> {
    return compare(password, passwordHash);
  }

  hashPassword(password: string, workFactor: number): Promise<string> {
    return hash(password, workFactor);
  }

  randomToken(byteLength: number): string {
    return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
  }

  safeEqual(left: string, right: string): boolean {
    return left === right;
  }

  async sha256(value: string | Uint8Array): Promise<string> {
    // The digest reads the bytes where they are; copying a file one byte at a time first cost as much as hashing it.
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
    return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)));
  }

  uuid(): string {
    return crypto.randomUUID();
  }
}
