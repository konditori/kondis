import { forwardedClientAddress, parseTrustedProxies } from './trusted-proxies.mjs';

const apiPrefix = '/api/v1/';

let trustedProxies;

// workerd does not expose the peer address, so serve.mjs checks it. A connection from a proxy in
// KONDIS_TRUSTED_PROXIES reaches workerd on the "proxied" socket with its forwarding headers;
// every other connection arrives on the "http" socket, which removes them. Whatever forwarding
// headers are left here therefore came from a trusted proxy. The client address is reduced to one
// value in both CF-Connecting-IP, which the web Worker's getClientAddress() reads, and
// X-Forwarded-For, which the API reads for bearer clients.
function forwardClientAddress(headers, env) {
  trustedProxies ??= parseTrustedProxies(env.KONDIS_TRUSTED_PROXIES);
  const address = forwardedClientAddress(headers, trustedProxies);
  headers.delete('cf-connecting-ip');
  headers.delete('x-forwarded-for');
  if (address) {
    headers.set('cf-connecting-ip', address);
    headers.set('x-forwarded-for', address);
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const hasBearer = ['authorization', 'x-kondis-authorization'].some((header) =>
      /^Bearer \S+$/.test(request.headers.get(header) ?? ''),
    );
    if (!url.pathname.startsWith(apiPrefix) || !hasBearer) {
      const upstream = new Request(request);
      forwardClientAddress(upstream.headers, env);
      return env.WEB.fetch(upstream);
    }

    // Bearer clients do not depend on SvelteKit's session-cookie or form handling.
    // Drop cookies so this path cannot turn a browser session into API authorization.
    url.pathname = url.pathname.slice(apiPrefix.length - 1);
    const upstream = new Request(url, request);
    upstream.headers.delete('cookie');
    forwardClientAddress(upstream.headers, env);
    return env.API.fetch(upstream);
  },
};
