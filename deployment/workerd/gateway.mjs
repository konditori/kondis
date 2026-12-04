const apiPrefix = '/api/v1/';

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const hasBearer = ['authorization', 'x-kondis-authorization'].some((header) =>
      /^Bearer \S+$/.test(request.headers.get(header) ?? ''),
    );
    if (!url.pathname.startsWith(apiPrefix) || !hasBearer) {
      return env.WEB.fetch(request);
    }

    // Bearer clients do not depend on SvelteKit's session-cookie or form handling.
    // Drop cookies so this path cannot turn a browser session into API authorization.
    url.pathname = url.pathname.slice(apiPrefix.length - 1);
    const upstream = new Request(url, request);
    upstream.headers.delete('cookie');
    return env.API.fetch(upstream);
  },
};
