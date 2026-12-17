// KONDIS_TRUSTED_PROXIES lists the reverse proxies whose forwarding headers Kondis believes, as IP
// addresses or CIDR ranges separated by commas or spaces. Plain JavaScript, because both the Node
// supervisor in serve.mjs and the gateway Worker use it.

const parseIPv4 = (text) => {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined;
    value = (value << 8n) | BigInt(part);
  }
  return value;
};

const parseIPv6Words = (text, last) => {
  if (text === '') return [];
  const words = [];
  const pieces = text.split(':');
  for (const [index, piece] of pieces.entries()) {
    if (last && index === pieces.length - 1 && piece.includes('.')) {
      const ipv4 = parseIPv4(piece);
      if (ipv4 === undefined) return undefined;
      words.push(Number(ipv4 >> 16n), Number(ipv4 & 0xffffn));
    } else if (/^[\da-f]{1,4}$/i.test(piece)) {
      words.push(Number.parseInt(piece, 16));
    } else {
      return undefined;
    }
  }
  return words;
};

const parseIPv6 = (text) => {
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const left = parseIPv6Words(halves[0], halves.length === 1);
  const right = halves.length === 2 ? parseIPv6Words(halves[1], true) : [];
  if (!left || !right) return undefined;
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  return [...left, ...Array(missing).fill(0), ...right].reduce((value, word) => (value << 16n) | BigInt(word), 0n);
};

/** Parses an IPv4 or IPv6 address. An IPv4-mapped IPv6 address, as Node reports IPv4 peers on a dual-stack socket, counts as IPv4. */
export const parseAddress = (text) => {
  const address = text.trim().replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '');
  const ipv4 = parseIPv4(address);
  if (ipv4 !== undefined) return { bits: 32, value: ipv4 };
  const ipv6 = address.includes(':') ? parseIPv6(address) : undefined;
  if (ipv6 === undefined) return undefined;
  if (ipv6 >> 32n === 0xffffn) return { bits: 32, value: ipv6 & 0xffffffffn };
  return { bits: 128, value: ipv6 };
};

/** Parses KONDIS_TRUSTED_PROXIES, and throws on an entry that is not an address or CIDR range. */
export const parseTrustedProxies = (setting = '') =>
  setting
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((entry) => {
      const [address, prefixText, extra] = entry.split('/');
      const parsed = parseAddress(address);
      const prefix = prefixText === undefined ? parsed?.bits : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : NaN;
      if (!parsed || extra !== undefined || !(prefix >= 0 && prefix <= parsed.bits)) {
        throw new Error(`KONDIS_TRUSTED_PROXIES: ${entry} is not an IP address or CIDR range`);
      }
      const shift = BigInt(parsed.bits - prefix);
      return { entry, bits: parsed.bits, shift, network: parsed.value >> shift };
    });

export const isTrustedProxy = (ranges, address) => {
  const parsed = address === undefined ? undefined : parseAddress(address);
  return !!parsed && ranges.some((range) => range.bits === parsed.bits && parsed.value >> range.shift === range.network);
};

const unbracket = (address) => address.replace(/^\[(.*)\]$/, '$1');

/**
 * The client behind a trusted proxy. X-Forwarded-For is read from the right, skipping the trusted
 * proxies that appended to it, so a client cannot choose its address by sending the header itself.
 * Cloudflare appends to it as well. CF-Connecting-IP counts only without X-Forwarded-For, because a
 * proxy other than Cloudflare passes a client's copy of it along unchanged.
 */
export const forwardedClientAddress = (headers, ranges) => {
  const hops = (headers.get('x-forwarded-for') ?? '').split(',').map((hop) => hop.trim()).filter(Boolean);
  for (let index = hops.length - 1; index >= 0; index--) {
    if (!parseAddress(hops[index])) return undefined;
    if (index === 0 || !isTrustedProxy(ranges, hops[index])) return unbracket(hops[index]);
  }
  const connecting = headers.get('cf-connecting-ip')?.trim();
  return connecting && parseAddress(connecting) ? unbracket(connecting) : undefined;
};
