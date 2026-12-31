import { compare, hash } from 'bcrypt-ts/browser';

import { CryptoRepository } from 'src/contracts/crypto.repository';
import { sha256Hex } from 'src/utils/hash';

const bytesToBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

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

  sha256(value: string | Uint8Array): Promise<string> {
    return sha256Hex(value);
  }

  uuid(): string {
    return crypto.randomUUID();
  }
}
