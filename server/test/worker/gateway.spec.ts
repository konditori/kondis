/// <reference types="@cloudflare/vitest-plugin/types" />
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { describe, expect, it, vi } from 'vitest';

// @ts-expect-error The gateway is a plain JavaScript module outside this package.
// eslint-disable-next-line no-restricted-imports
import gatewayModule from '../../../deployment/workerd/gateway.mjs';

type Fetch = (request: Request) => Response | Promise<Response>;
const gateway = gatewayModule as { fetch: (request: Request, env: unknown) => Promise<Response> };
const large = JSON.stringify({
  items: Array.from({ length: 500 }, (_, index) => ({ index, name: `Activity ${index}` })),
});
const { WebSocketPair } = globalThis as unknown as { WebSocketPair: new () => WebSocket[] };
const decoders = { br: brotliDecompressSync, gzip: gunzipSync };

const send = async (
  path: string,
  upstream: Response | Fetch,
  {
    encoding = 'gzip, deflate, br',
    bearer = true,
    ...init
  }: RequestInit & { encoding?: string; bearer?: boolean } = {},
) => {
  const fetch = vi.fn(typeof upstream === 'function' ? upstream : () => upstream);
  const service = { fetch };
  const headers = new Headers(init.headers);
  headers.set('accept-encoding', encoding);
  if (bearer) {
    headers.set('authorization', 'Bearer token');
  }
  const request = new Request(`https://fitness.example${path}`, { ...init, headers });
  const response = await gateway.fetch(request, { API: service, WEB: service, ASSETS: service });
  return { response, fetch };
};
const jsonResponse = (body = large, headers: HeadersInit = {}) =>
  new Response(body, { headers: { 'content-type': 'application/json', ...headers } });
const decode = async (response: Response, encoding: keyof typeof decoders) =>
  decoders[encoding](new Uint8Array(await response.arrayBuffer())).toString();

describe('self-hosted gateway compression', () => {
  it.each([
    ['gzip, deflate, br', 'br'],
    ['gzip', 'gzip'],
    ['br;q=0, GZIP;q=0.5', 'gzip'],
  ] as const)('answers "%s" with %s', async (encoding, expected) => {
    const { response } = await send('/api/v1/feed', jsonResponse(), { encoding });
    expect(response.headers.get('content-encoding')).toBe(expected);
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(await decode(response, expected)).toBe(large);
  });

  it.each(['', 'identity', 'gzip;q=0, br;q=0.0', 'zstd'])(
    'sends JSON as it is to a client with "%s"',
    async (encoding) => {
      const { response } = await send('/api/v1/feed', jsonResponse(), { encoding });
      expect(response.headers.has('content-encoding')).toBe(false);
      expect(response.headers.get('vary')).toBe('Accept-Encoding');
      expect(await response.text()).toBe(large);
    },
  );

  it('compresses a finished page and keeps its headers', async () => {
    const headers = new Headers({
      'content-type': 'text/html',
      'content-length': String(large.length),
      etag: '"page"',
      vary: 'Accept-Language, Cookie',
    });
    headers.append('set-cookie', 'a=1');
    headers.append('set-cookie', 'b=2');
    const { response } = await send('/', new Response(large, { headers }), { bearer: false });
    expect(response.headers.get('content-encoding')).toBe('br');
    expect(response.headers.get('content-length')).not.toBe(String(large.length));
    expect(response.headers.get('etag')).toBe('W/"page"');
    expect(response.headers.get('vary')).toBe('Accept-Language, Cookie, Accept-Encoding');
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await decode(response, 'br')).toBe(large);
  });

  it('leaves small bodies alone', async () => {
    for (const headers of [{}, { 'content-length': '2' }] as HeadersInit[]) {
      const { response } = await send('/api/v1/ping', jsonResponse('{}', headers));
      expect(response.headers.has('content-encoding')).toBe(false);
      expect(await response.text()).toBe('{}');
    }
  });

  it.each<[string, () => Response, RequestInit?]>([
    ['an event stream', () => new Response(large, { headers: { 'content-type': 'text/event-stream' } })],
    ['a streamed page', () => new Response(new Response(large).body, { headers: { 'content-type': 'text/html' } })],
    ['a video', () => new Response(large, { headers: { 'content-type': 'video/mp4' } })],
    ['an archive', () => new Response(large, { headers: { 'content-type': 'application/zip' } })],
    [
      'a byte range',
      () =>
        new Response(large, {
          status: 206,
          headers: { 'content-type': 'application/json', 'content-range': 'bytes 0-9/10' },
        }),
    ],
    ['a 304', () => new Response(null, { status: 304, headers: { etag: '"page"' } })],
    ['an error', () => Response.json({ message: large }, { status: 500 })],
    ['an encoded body', () => jsonResponse(large, { 'content-encoding': 'gzip' })],
    ['a WebSocket', () => new Response(null, { status: 101, webSocket: new WebSocketPair()[0] } as ResponseInit)],
    ['a HEAD response', () => jsonResponse(), { method: 'HEAD' }],
    ['a POST response', () => jsonResponse(), { method: 'POST' }],
  ])('passes %s through untouched', async (_, upstream, init) => {
    const original = upstream();
    const { response } = await send('/api/v1/thing', original, init);
    expect(response).toBe(original);
  });
});

const clientAddress = async (headers: HeadersInit, trust: string) => {
  const fetch = vi.fn((request: Request) => new Response(request.headers.get('cf-connecting-ip')));
  const request = new Request('https://fitness.example/login', { headers });
  const response = await gateway.fetch(request, { WEB: { fetch }, KONDIS_TRUST_PROXY_HEADERS: trust });
  return response.text();
};

describe('self-hosted gateway client address', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['192.0.2.66, 203.0.113.7', '203.0.113.7'],
    [undefined, ''],
  ])('takes the last entry of X-Forwarded-For "%s"', async (forwarded, expected) => {
    const headers = { 'cf-connecting-ip': '192.0.2.66', ...(forwarded && { 'x-forwarded-for': forwarded }) };
    expect(await clientAddress(headers, 'true')).toBe(expected);
    expect(await clientAddress(headers, 'false')).toBe('');
  });
});

describe('self-hosted gateway assets', () => {
  const script = '/_app/immutable/chunks/a.js';
  const files: Fetch = (request) => {
    const { pathname } = new URL(request.url);
    if (request.headers.get('if-none-match') === '"copy"') {
      return new Response(null, { status: 304, headers: { etag: '"copy"', 'content-type': 'application/gzip' } });
    }
    if (pathname === `${script}.br` || pathname === `${script}.gz`) {
      return new Response(pathname, {
        headers: { 'content-type': 'application/octet-stream', etag: '"copy"', 'cache-control': 'immutable' },
      });
    }
    return pathname === script
      ? new Response(large, { headers: { 'content-type': 'text/javascript; charset=utf-8', etag: '"file"' } })
      : new Response(null, { status: 404 });
  };

  it.each([
    ['gzip, br', 'br', `${script}.br`],
    ['gzip', 'gzip', `${script}.gz`],
  ])('serves the compressed copy for "%s"', async (encoding, expected, body) => {
    const { response, fetch } = await send(script, files, { encoding, bearer: false });
    expect(fetch).toHaveBeenCalledOnce();
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'text/javascript; charset=utf-8',
      'content-encoding': expected,
      'cache-control': 'immutable',
      etag: '"copy"',
      vary: 'Accept-Encoding',
    });
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(body);
  });

  it('serves the compressed copy of a translation catalog', async () => {
    const catalog = '/_app/immutable/assets/en.json';
    const { response, fetch } = await send(catalog, (request) => new Response(new URL(request.url).pathname), {
      bearer: false,
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('content-encoding')).toBe('br');
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe(`${catalog}.br`);
  });

  it('answers a conditional request for the copy with a 304', async () => {
    const { response } = await send(script, files, { bearer: false, headers: { 'if-none-match': '"copy"' } });
    expect(response.status).toBe(304);
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
  });

  it('serves the file itself to a client without compression', async () => {
    const { response } = await send(script, files, { encoding: 'identity', bearer: false });
    expect(response.headers.has('content-encoding')).toBe(false);
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(response.headers.get('etag')).toBe('"file"');
    expect(await response.text()).toBe(large);
  });

  it('compresses a file that has no compressed copy', async () => {
    const { response } = await send(
      script,
      (request) => (new URL(request.url).pathname === script ? files(request) : new Response(null, { status: 404 })),
      { bearer: false },
    );
    expect(response.headers.get('content-encoding')).toBe('br');
    expect(await decode(response, 'br')).toBe(large);
  });
});
