const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const randomHexToken = (): string => toHex(crypto.getRandomValues(new Uint8Array(32)));

export const sha256Hex = async (value: string | Uint8Array): Promise<string> => {
  // The digest reads the bytes where they are; copying a file one byte at a time first cost as much as hashing it.
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)));
};
