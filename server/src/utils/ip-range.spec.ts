import { isAddressAllowed, isRange, parseAddress, parseRange } from 'src/utils/ip-range';
import { describe, expect, it } from 'vitest';

describe('parseAddress', () => {
  it('reads IPv4 and IPv6 addresses', () => {
    expect(parseAddress('192.0.2.1')).toEqual({ version: 4, value: 0xc0_00_02_01n });
    expect(parseAddress('2001:db8::1')).toEqual({ version: 6, value: (0x20_01_0d_b8n << 96n) | 1n });
    expect(parseAddress('::')).toEqual({ version: 6, value: 0n });
    expect(parseAddress('::1')).toEqual({ version: 6, value: 1n });
  });

  it('treats an IPv4-mapped IPv6 address as IPv4', () => {
    expect(parseAddress('::ffff:192.0.2.1')).toEqual({ version: 4, value: 0xc0_00_02_01n });
    expect(parseAddress('::ffff:c000:201')).toEqual({ version: 4, value: 0xc0_00_02_01n });
  });

  it.each([
    '',
    '1.2.3',
    '1.2.3.4.5',
    '256.1.1.1',
    '01.2.3.4',
    '1::2::3',
    ':1:2',
    '1:2:3:4:5:6:7:8::',
    'fe80::1%eth0',
    '1.2.3.4::',
    '::1.2.3.4:5',
    'g::1',
    'localhost',
  ])('refuses %j', (text) => {
    expect(parseAddress(text)).toBeUndefined();
  });
});

describe('parseRange', () => {
  it('reads single addresses and CIDR ranges, masking host bits', () => {
    expect(parseRange('192.0.2.7')).toEqual({ version: 4, network: 0xc0_00_02_07n, prefix: 32 });
    expect(parseRange(' 192.0.2.7/24 ')).toEqual({ version: 4, network: 0xc0_00_02_00n, prefix: 24 });
    expect(parseRange('2001:db8::/32')).toEqual({ version: 6, network: 0x20_01_0d_b8n << 96n, prefix: 32 });
    expect(parseRange('0.0.0.0/0')).toEqual({ version: 4, network: 0n, prefix: 0 });
  });

  it('counts a mapped range in IPv4 bits', () => {
    expect(parseRange('::ffff:192.0.2.0/120')).toEqual({ version: 4, network: 0xc0_00_02_00n, prefix: 24 });
  });

  it.each([
    '192.0.2.0/33',
    '2001:db8::/129',
    '192.0.2.0/',
    '192.0.2.0/-1',
    '192.0.2.0/08',
    '1.2.3.4/8/8',
    '/8',
    '::ffff:1.2.3.4/90',
  ])('refuses %j', (text) => {
    expect(isRange(text)).toBe(false);
  });
});

describe('isAddressAllowed', () => {
  it('allows any address, or none at all, when there are no ranges', () => {
    expect(isAddressAllowed('198.51.100.1', [])).toBe(true);
    expect(isAddressAllowed(undefined, [])).toBe(true);
  });

  it('matches addresses inside the ranges only', () => {
    const ranges = ['192.0.2.0/24', '2001:db8::/32', '203.0.113.9'];
    expect(isAddressAllowed('192.0.2.200', ranges)).toBe(true);
    expect(isAddressAllowed('::ffff:192.0.2.200', ranges)).toBe(true);
    expect(isAddressAllowed('2001:db8:1::5', ranges)).toBe(true);
    expect(isAddressAllowed('203.0.113.9', ranges)).toBe(true);
    expect(isAddressAllowed('203.0.113.10', ranges)).toBe(false);
    expect(isAddressAllowed('192.0.3.1', ranges)).toBe(false);
    expect(isAddressAllowed('2001:db9::1', ranges)).toBe(false);
  });

  it('never matches across IP versions or for an unknown address', () => {
    expect(isAddressAllowed('::', ['0.0.0.0/0'])).toBe(false);
    expect(isAddressAllowed('0.0.0.0', ['::/0'])).toBe(false);
    expect(isAddressAllowed(undefined, ['0.0.0.0/0'])).toBe(false);
    expect(isAddressAllowed('not an address', ['0.0.0.0/0'])).toBe(false);
  });
});
