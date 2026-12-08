const apiPrefix = '/api/v1/';

// workerd does not expose the peer address. The web Worker's getClientAddress() reads
// CF-Connecting-IP and forwards it to the API as the browser's rate-limit identity, so only a
// trusted reverse proxy may supply it. Without proxy trust there is no client address.
function clientAddress(request, env) {
  if (env.KONDIS_TRUST_PROXY_HEADERS !== 'true') return undefined;
  return request.headers.get('cf-connecting-ip')?.trim()
    || request.headers.get('x-forwarded-for')?.split(',', 1)[0]?.trim()
    || undefined;
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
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
  },
};
