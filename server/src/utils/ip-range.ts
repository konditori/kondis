/**
IPv4 and IPv6 addresses and CIDR ranges, for API key allowlists. Runtime-neutral: Workers have no `node:net`.
An IPv4-mapped IPv6 address (`::ffff:192.0.2.1`, what a dual-stack Node socket reports) counts as its IPv4 address.
*/
type Address = { version: 4 | 6; value: bigint };
type Range = { version: 4 | 6; network: bigint; prefix: number };

const BITS = { 4: 32, 6: 128 } as const;
const MAPPED_PREFIX = 0xff_ffn << 32n;

const parseIPv4 = (text: string): bigint | undefined => {
  const parts = text.split('.');
  // Leading zeros are refused: some parsers read them as octal.
  if (parts.length !== 4 || parts.some((part) => !(/^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255))) {
    return undefined;
  }
  return parts.reduce((value, part) => (value << 8n) | BigInt(part), 0n);
};

// The 16-bit groups of one side of `::`. An embedded IPv4 address may only end the whole address.
const parseGroups = (half: string, ipv4Tail: boolean): bigint[] | undefined => {
  if (half === '') {
    return [];
  }
  const result: bigint[] = [];
  const parts = half.split(':');
  for (const [index, part] of parts.entries()) {
    if (ipv4Tail && index === parts.length - 1 && part.includes('.')) {
      const v4 = parseIPv4(part);
      if (v4 === undefined) {
        return undefined;
      }
      result.push(v4 >> 16n, v4 & 0xff_ffn);
    } else if (/^[\da-f]{1,4}$/i.test(part)) {
      result.push(BigInt(`0x${part}`));
    } else {
      return undefined;
    }
  }
  return result;
};

const parseIPv6 = (text: string): bigint | undefined => {
  const halves = text.split('::');
  if (halves.length > 2) {
    return undefined;
  }
  const head = parseGroups(halves[0]!, halves.length === 1);
  const tail = halves.length === 2 ? parseGroups(halves[1]!, true) : [];
  if (!head || !tail) {
    return undefined;
  }
  // `::` stands for at least one zero group.
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) {
    return undefined;
  }
  return [...head, ...Array.from({ length: missing }, () => 0n), ...tail].reduce(
    (value, group) => (value << 16n) | group,
    0n,
  );
};

export const parseAddress = (text: string): Address | undefined => {
  const v4 = parseIPv4(text);
  if (v4 !== undefined) {
    return { version: 4, value: v4 };
  }
  const v6 = parseIPv6(text);
  if (v6 === undefined) {
    return undefined;
  }
  return v6 >> 32n === 0xff_ffn ? { version: 4, value: v6 - MAPPED_PREFIX } : { version: 6, value: v6 };
};

const mask = (version: 4 | 6, prefix: number) => {
  const bits = BigInt(BITS[version]);
  return ((1n << bits) - 1n) ^ ((1n << (bits - BigInt(prefix))) - 1n);
};

/**
Parse `192.0.2.1`, `192.0.2.0/24`, `2001:db8::1` or `2001:db8::/32`. Host bits after the prefix are ignored, as
Cloudflare does. A mapped IPv6 range becomes the IPv4 range it covers.
*/
export const parseRange = (text: string): Range | undefined => {
  const [addressText, prefixText, extra] = text.trim().split('/', 3);
  if (extra !== undefined || !addressText) {
    return undefined;
  }
  const mapped = parseIPv6(addressText);
  const address = parseAddress(addressText);
  if (!address) {
    return undefined;
  }
  // A mapped address written in IPv6 form counts its prefix over 128 bits.
  const offset = address.version === 4 && mapped !== undefined ? 96 : 0;
  let prefix = BITS[address.version];
  if (prefixText !== undefined) {
    if (!/^(0|[1-9]\d{0,2})$/.test(prefixText)) {
      return undefined;
    }
    prefix = Number(prefixText) - offset;
    if (prefix < 0 || prefix > BITS[address.version]) {
      return undefined;
    }
  }
  return { version: address.version, network: address.value & mask(address.version, prefix), prefix };
};

export const isRange = (text: string): boolean => parseRange(text) !== undefined;

/**
Whether an address may use a credential limited to `ranges`. No ranges means any address, and with ranges an
unknown address never matches.
*/
export const isAddressAllowed = (address: string | undefined, ranges: readonly string[]): boolean => {
  if (ranges.length === 0) {
    return true;
  }
  const parsed = address === undefined ? undefined : parseAddress(address);
  if (!parsed) {
    return false;
  }
  return ranges.some((text) => {
    const range = parseRange(text);
    return range?.version === parsed.version && (parsed.value & mask(parsed.version, range.prefix)) === range.network;
  });
};
