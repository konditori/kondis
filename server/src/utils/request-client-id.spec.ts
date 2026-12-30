import { describe, expect, it } from 'vitest';

import { requestClientId, type RequestClientContext } from 'src/utils/request-client-id';

const SECRET = 'a'.repeat(64);

const context = (headers: Record<string, string>, remoteAddress?: string): RequestClientContext => {
  const lowerCased = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  return {
    env: remoteAddress ? { incoming: { socket: { remoteAddress } } } : {},
    req: { header: (name) => lowerCased.get(name.toLowerCase()) },
  };
};

describe(requestClientId.name, () => {
  it('uses the web-tier client address only with the shared secret, whatever proxy trust says', () => {
    const headers = { 'X-Kondis-Client-Address': '203.0.113.7', 'X-Kondis-Web-Proxy-Secret': SECRET };

    expect(requestClientId(context(headers, '172.18.0.5'), { trustProxyHeaders: false, webProxySecret: SECRET })).toBe(
      '203.0.113.7',
    );
    expect(requestClientId(context(headers), { trustProxyHeaders: false, webProxySecret: SECRET })).toBe('203.0.113.7');
    expect(requestClientId(context(headers), { trustProxyHeaders: true, webProxySecret: SECRET })).toBe('203.0.113.7');
  });

  it('ignores a client-sent address without the right secret', () => {
    for (const secret of [undefined, 'wrong', `${SECRET}x`, SECRET.slice(1)]) {
      const headers: Record<string, string> = { 'X-Kondis-Client-Address': '203.0.113.7' };
      if (secret) {
        headers['X-Kondis-Web-Proxy-Secret'] = secret;
      }

      expect(
        requestClientId(context(headers, '172.18.0.5'), { trustProxyHeaders: false, webProxySecret: SECRET }),
      ).toBe('172.18.0.5');
      expect(requestClientId(context(headers), { trustProxyHeaders: false, webProxySecret: SECRET })).toBeUndefined();
    }
  });

  it('ignores the web-tier headers when the API has no secret configured', () => {
    const headers = { 'X-Kondis-Client-Address': '203.0.113.7', 'X-Kondis-Web-Proxy-Secret': '' };

    expect(requestClientId(context(headers), {})).toBeUndefined();
    expect(requestClientId(context(headers), { webProxySecret: '' })).toBeUndefined();
  });

  it('rejects a malformed web-tier address', () => {
    const headers = { 'X-Kondis-Client-Address': 'not-an-address', 'X-Kondis-Web-Proxy-Secret': SECRET };

    expect(requestClientId(context(headers, '172.18.0.5'), { trustProxyHeaders: false, webProxySecret: SECRET })).toBe(
      '172.18.0.5',
    );
  });

  it('returns undefined instead of a shared id when no trusted address exists', () => {
    const headers = { 'CF-Connecting-IP': '198.51.100.1', 'X-Forwarded-For': '198.51.100.2' };

    expect(requestClientId(context(headers), { trustProxyHeaders: false })).toBeUndefined();
    expect(requestClientId(context(headers), { trustProxyHeaders: false, runsOnCloudflare: true })).toBeUndefined();
    expect(requestClientId(context({}), { trustProxyHeaders: true })).toBeUndefined();
  });

  it('takes only what the nearest proxy wrote, not what the caller sent', () => {
    const trusted = { trustProxyHeaders: true };
    const spoofed = { 'CF-Connecting-IP': '192.0.2.66' };

    // A proxy that replaces the header, one that appends to it, and one that sets nothing.
    expect(requestClientId(context({ ...spoofed, 'X-Forwarded-For': '203.0.113.7' }), trusted)).toBe('203.0.113.7');
    expect(requestClientId(context({ ...spoofed, 'X-Forwarded-For': '192.0.2.66, 203.0.113.7' }), trusted)).toBe(
      '203.0.113.7',
    );
    expect(requestClientId(context(spoofed, '172.18.0.5'), trusted)).toBe('172.18.0.5');
    expect(requestClientId(context(spoofed), trusted)).toBeUndefined();
  });

  it('takes only the address that Cloudflare set on a Worker', () => {
    const cloudflare = { trustProxyHeaders: true, runsOnCloudflare: true };
    const headers = { 'X-Forwarded-For': '192.0.2.66' };

    expect(requestClientId(context({ ...headers, 'CF-Connecting-IP': '203.0.113.7' }), cloudflare)).toBe('203.0.113.7');
    expect(requestClientId(context(headers), cloudflare)).toBeUndefined();
  });
});
