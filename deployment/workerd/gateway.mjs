import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const apiPrefix = '/api/v1/';
const immutablePrefix = '/_app/immutable/';
const immutableTypes = {
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json',
};

// In order of preference. The fastest levels: they run on the one thread that serves every request,
// and slower ones save little on these bodies. Browsers offer Brotli only over HTTPS.
const encoders = {
  br: (bytes) => brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 1, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength },
  }),
  gzip: (bytes) => gzipSync(bytes, { level: 1 }),
};
const compressibleTypes = new Set(['application/json', 'text/css', 'text/html', 'text/javascript']);
const minimumSize = 1024;

// workerd does not expose the peer address. The web Worker's getClientAddress() reads
// CF-Connecting-IP and forwards it to the API as the browser's rate-limit identity, so the gateway
// sets that header to the address the trusted reverse proxy saw. That is the last X-Forwarded-For
// entry: a caller can send CF-Connecting-IP and the entries before it. Without proxy trust there is
// no client address.
function clientAddress(request, env) {
  if (env.KONDIS_TRUST_PROXY_HEADERS !== 'true') return undefined;
  return request.headers.get('x-forwarded-for')?.split(',').at(-1).trim() || undefined;
}

function acceptedEncoding(request) {
  const accepted = (request.headers.get('accept-encoding') ?? '').toLowerCase().split(',').flatMap((entry) => {
    const [name, ...parameters] = entry.split(';').map((part) => part.trim());
    return parameters.some((parameter) => /^q=0(\.0*)?$/.test(parameter)) ? [] : [name];
  });
  return Object.keys(encoders).find((encoding) => accepted.includes(encoding));
}

// build.mjs writes a .br and a .gz file next to each script, stylesheet and translation catalog.
async function precompressed(request, url, env) {
  const type = immutableTypes[url.pathname.slice(url.pathname.lastIndexOf('.') + 1)];
  const encoding = acceptedEncoding(request);
  if (!type || !encoding || !['GET', 'HEAD'].includes(request.method)) return undefined;
  const file = new URL(url);
  file.pathname += encoding === 'br' ? '.br' : '.gz';
  const response = await env.ASSETS.fetch(new Request(file, request));
  if (response.status !== 200 && response.status !== 304) return undefined;
  const headers = new Headers(response.headers);
  headers.append('vary', 'Accept-Encoding');
  headers.set('content-type', type);
  if (response.status === 200) headers.set('content-encoding', encoding);
  return new Response(response.body, { status: response.status, headers, encodeBody: 'manual' });
}

// Compresses finished pages, JSON, and scripts that have no compressed copy. Everything else passes
// through as it is: event streams and WebSockets, which must not wait for a compressor, and images,
// videos and archives, which are compressed already.
async function compress(request, response) {
  if (request.method !== 'GET' || response.status !== 200 || response.headers.has('content-encoding')) return response;
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const length = response.headers.get('content-length');
  // SvelteKit sends a page without a length when it streams parts of it later.
  if (!compressibleTypes.has(type) || (type === 'text/html' && length === null)) return response;

  const headers = new Headers(response.headers);
  headers.append('vary', 'Accept-Encoding');
  const encoding = acceptedEncoding(request);
  if (!encoding || (length !== null && Number(length) < minimumSize)) {
    return new Response(response.body, { status: response.status, headers });
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength < minimumSize) return new Response(bytes, { status: response.status, headers });
  headers.set('content-encoding', encoding);
  headers.delete('content-length');
  // The compressed bytes differ from those a strong ETag names.
  const etag = headers.get('etag');
  if (etag?.startsWith('"')) headers.set('etag', `W/${etag}`);
  return new Response(encoders[encoding](bytes), { status: response.status, headers, encodeBody: 'manual' });
}

function route(request, url, env) {
  const address = clientAddress(request, env);
  const hasBearer = ['authorization', 'x-kondis-authorization'].some((header) =>
    /^Bearer \S+$/.test(request.headers.get(header) ?? ''),
  );
  if (!url.pathname.startsWith(apiPrefix) || !hasBearer) {
    const upstream = new Request(request);
    upstream.headers.delete('cf-connecting-ip');
    if (address) upstream.headers.set('cf-connecting-ip', address);
    return env.WEB.fetch(upstream);
  }

  // Bearer clients do not depend on SvelteKit's session-cookie or form handling.
  // Drop cookies so this path cannot turn a browser session into API authorization.
  url.pathname = url.pathname.slice(apiPrefix.length - 1);
  const upstream = new Request(url, request);
  upstream.headers.delete('cookie');
  return env.API.fetch(upstream);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith(immutablePrefix)) {
      const response = await precompressed(request, url, env);
      if (response) return response;
    }
    return compress(request, await route(request, url, env));
  },
};
