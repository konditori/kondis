import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import gateway from './gateway.mjs';
import { forwardedClientAddress, isTrustedProxy, parseAddress, parseTrustedProxies } from './trusted-proxies.mjs';

describe('parseAddress', () => {
  it('reads IPv4, IPv6 and IPv4-mapped IPv6 addresses', () => {
    assert.deepEqual(parseAddress('192.0.2.1'), { bits: 32, value: 0xc0000201n });
    assert.deepEqual(parseAddress('::ffff:192.0.2.1'), { bits: 32, value: 0xc0000201n });
    assert.deepEqual(parseAddress('::1'), { bits: 128, value: 1n });
    assert.deepEqual(parseAddress('[2001:db8::1]'), { bits: 128, value: (0x20010db8n << 96n) | 1n });
    assert.deepEqual(parseAddress('fe80::1%eth0'), { bits: 128, value: (0xfe80n << 112n) | 1n });
  });

  it('rejects anything else', () => {
    for (const text of ['', 'unknown', '256.0.0.1', '1.2.3', '1.2.3.4:80', '1::2::3', '1:2:3:4:5:6:7:8:9', '::1.2.3', 'example.com']) {
      assert.equal(parseAddress(text), undefined, text);
    }
  });
});

describe('parseTrustedProxies', () => {
  it('reads addresses and ranges separated by commas or spaces', () => {
    const ranges = parseTrustedProxies(' 10.0.0.0/8, 192.0.2.7  2001:db8::/32 ');
    assert.deepEqual(ranges.map(({ entry }) => entry), ['10.0.0.0/8', '192.0.2.7', '2001:db8::/32']);
  });

  it('is empty when unset', () => {
    assert.deepEqual(parseTrustedProxies(undefined), []);
    assert.deepEqual(parseTrustedProxies(''), []);
  });

  it('throws on an invalid entry', () => {
    for (const entry of ['true', '10.0.0.0/33', '10.0.0.0/', '10.0.0.0/8/8', '::/129', 'proxy.lan']) {
      assert.throws(() => parseTrustedProxies(entry), /KONDIS_TRUSTED_PROXIES/, entry);
    }
  });
});

describe('isTrustedProxy', () => {
  const ranges = parseTrustedProxies('10.1.0.0/16,192.0.2.7,2001:db8::/32');

  it('matches addresses inside the listed ranges only', () => {
    assert.equal(isTrustedProxy(ranges, '10.1.255.3'), true);
    assert.equal(isTrustedProxy(ranges, '::ffff:10.1.0.1'), true);
    assert.equal(isTrustedProxy(ranges, '192.0.2.7'), true);
    assert.equal(isTrustedProxy(ranges, '2001:db8:ffff::1'), true);
    assert.equal(isTrustedProxy(ranges, '10.2.0.1'), false);
    assert.equal(isTrustedProxy(ranges, '192.0.2.8'), false);
    assert.equal(isTrustedProxy(ranges, '2001:db9::1'), false);
    assert.equal(isTrustedProxy(ranges, undefined), false);
  });

  it('trusts nothing without ranges, and everything of a family with /0', () => {
    assert.equal(isTrustedProxy([], '127.0.0.1'), false);
    assert.equal(isTrustedProxy(parseTrustedProxies('0.0.0.0/0'), '203.0.113.9'), true);
    assert.equal(isTrustedProxy(parseTrustedProxies('0.0.0.0/0'), '2001:db8::1'), false);
  });
});

describe('forwardedClientAddress', () => {
  const ranges = parseTrustedProxies('10.0.0.0/8');
  const address = (headers) => forwardedClientAddress(new Headers(headers), ranges);

  it('takes the last X-Forwarded-For hop that is not a trusted proxy', () => {
    assert.equal(address({ 'x-forwarded-for': '203.0.113.9' }), '203.0.113.9');
    assert.equal(address({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }), '203.0.113.9');
    assert.equal(address({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 10.0.0.2' }), '203.0.113.9');
    assert.equal(address({ 'x-forwarded-for': '10.0.0.3, 10.0.0.2' }), '10.0.0.3');
    assert.equal(address({ 'x-forwarded-for': '[2001:db8::1]' }), '2001:db8::1');
  });

  it('gives no address for a malformed hop', () => {
    assert.equal(address({ 'x-forwarded-for': '203.0.113.9, unknown' }), undefined);
  });

  it('uses CF-Connecting-IP only without X-Forwarded-For', () => {
    assert.equal(address({ 'cf-connecting-ip': '198.51.100.4' }), '198.51.100.4');
    assert.equal(address({ 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '198.51.100.4' }), '198.51.100.4');
    assert.equal(address({ 'cf-connecting-ip': 'nonsense' }), undefined);
    assert.equal(address({}), undefined);
  });
});

describe('gateway', () => {
  const env = (trusted = '') => {
    const seen = {};
    const capture = (name) => ({ fetch: (request) => ((seen[name] = request), new Response(name)) });
    return { seen, env: { WEB: capture('web'), API: capture('api'), KONDIS_TRUSTED_PROXIES: trusted } };
  };

  it('gives the web Worker one client address in both headers', async () => {
    const { seen, env: bindings } = env();
    await gateway.fetch(new Request('http://kondis/', {
      headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9', 'cf-connecting-ip': '7.7.7.7' },
    }), bindings);
    assert.equal(seen.web.headers.get('cf-connecting-ip'), '203.0.113.9');
    assert.equal(seen.web.headers.get('x-forwarded-for'), '203.0.113.9');
  });

  it('sends bearer API requests to the API without cookies and with the client address', async () => {
    const { seen, env: bindings } = env();
    await gateway.fetch(new Request('http://kondis/api/v1/ping', {
      headers: { authorization: 'Bearer token', cookie: 'kondis_session=x', 'x-forwarded-for': '203.0.113.9' },
    }), bindings);
    assert.equal(new URL(seen.api.url).pathname, '/ping');
    assert.equal(seen.api.headers.get('cookie'), null);
    assert.equal(seen.api.headers.get('x-forwarded-for'), '203.0.113.9');
  });

  it('removes the address headers when there is no usable address', async () => {
    const { seen, env: bindings } = env();
    await gateway.fetch(new Request('http://kondis/', { headers: { 'x-forwarded-for': 'unknown' } }), bindings);
    assert.equal(seen.web.headers.get('cf-connecting-ip'), null);
    assert.equal(seen.web.headers.get('x-forwarded-for'), null);
  });
});
