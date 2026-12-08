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

    expect(requestClientId(context(headers, '172.18.0.5'), false, SECRET)).toBe('203.0.113.7');
    expect(requestClientId(context(headers), false, SECRET)).toBe('203.0.113.7');
    expect(requestClientId(context(headers), true, SECRET)).toBe('203.0.113.7');
  });

  it('ignores a client-sent address without the right secret', () => {
    for (const secret of [undefined, 'wrong', `${SECRET}x`, SECRET.slice(1)]) {
      const headers: Record<string, string> = { 'X-Kondis-Client-Address': '203.0.113.7' };
      if (secret) {
        headers['X-Kondis-Web-Proxy-Secret'] = secret;
      }

      expect(requestClientId(context(headers, '172.18.0.5'), false, SECRET)).toBe('172.18.0.5');
      expect(requestClientId(context(headers), false, SECRET)).toBeUndefined();
    }
  });

  it('ignores the web-tier headers when the API has no secret configured', () => {
    const headers = { 'X-Kondis-Client-Address': '203.0.113.7', 'X-Kondis-Web-Proxy-Secret': '' };

    expect(requestClientId(context(headers), false, undefined)).toBeUndefined();
    expect(requestClientId(context(headers), false, '')).toBeUndefined();
  });

  it('rejects a malformed web-tier address', () => {
    const headers = { 'X-Kondis-Client-Address': 'not-an-address', 'X-Kondis-Web-Proxy-Secret': SECRET };

    expect(requestClientId(context(headers, '172.18.0.5'), false, SECRET)).toBe('172.18.0.5');
  });

  it('returns undefined instead of a shared id when no trusted address exists', () => {
    const headers = { 'CF-Connecting-IP': '198.51.100.1', 'X-Forwarded-For': '198.51.100.2' };

    expect(requestClientId(context(headers), false)).toBeUndefined();
    expect(requestClientId(context({}), true)).toBeUndefined();
    expect(requestClientId(context(headers), true)).toBe('198.51.100.1');
    expect(requestClientId(context({ 'X-Forwarded-For': '198.51.100.2, 10.0.0.1' }), true)).toBe('198.51.100.2');
  });
});
