import { compare, hash } from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { CryptoRepository } from 'src/contracts/crypto.repository';

export class NodeCryptoRepository extends CryptoRepository {
  comparePassword(password: string, passwordHash: string): Promise<boolean> {
    return compare(password, passwordHash);
  }

  hashPassword(password: string, workFactor: number): Promise<string> {
    return hash(password, workFactor);
  }

  randomToken(byteLength: number): string {
    return randomBytes(byteLength).toString('base64url');
  }

  sha256(value: string | Uint8Array): Promise<string> {
    return Promise.resolve(createHash('sha256').update(value).digest('hex'));
  }

  uuid(): string {
    return randomUUID();
  }
}
