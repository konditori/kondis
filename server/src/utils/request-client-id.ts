export type RequestClientContext = {
  env?: { incoming?: { socket?: { remoteAddress?: string } } };
  req: { header: (name: string) => string | undefined };
};

// The web tier forwards the browser's address on every API subrequest. The API accepts it only
// together with the shared web-proxy secret, whatever KONDIS_TRUST_PROXY_HEADERS says, because the
// web server's own socket address (Node) or no address at all (Workers) is all the API sees.
export const WEB_CLIENT_ADDRESS_HEADER = 'X-Kondis-Client-Address';
export const WEB_PROXY_SECRET_HEADER = 'X-Kondis-Web-Proxy-Secret';

const encoder = new TextEncoder();

// Runtime-neutral constant-time comparison: node:crypto is not available on every Worker path.
const secretsMatch = (presented: string, expected: string): boolean => {
  const left = encoder.encode(presented);
  const right = encoder.encode(expected);
  let difference = left.length ^ right.length;
  for (let index = 0; index < right.length; index++) {
    difference |= (left[index] ?? 0) ^ right[index]!;
  }
  return difference === 0;
};

const isAddress = (value: string | undefined): value is string =>
  !!value && value.length <= 64 && /^[\da-f.:]+$/i.test(value);

export type ClientAddressConfig = {
  trustProxyHeaders?: boolean;
  runsOnCloudflare?: boolean;
  webProxySecret?: string;
};

/**
 * The address the trusted proxy in front of the server saw. On Workers, Cloudflare itself sets
 * CF-Connecting-IP. Anywhere else the caller can send that header, so only the last X-Forwarded-For
 * entry counts: the one that the proxy next to the server wrote, whether it replaces the header or
 * appends to what the caller sent. Cloudflare Tunnel appends as well.
 */
const proxiedAddress = (context: RequestClientContext, runsOnCloudflare?: boolean): string | undefined =>
  runsOnCloudflare
    ? context.req.header('CF-Connecting-IP')
    : context.req.header('X-Forwarded-For')?.split(',').at(-1)?.trim();

/**
 * Returns the caller's address, or undefined when no trusted address is available. Callers must
 * not pool undefined into one shared per-client bucket.
 */
export const requestClientId = (
  context: RequestClientContext,
  { trustProxyHeaders, runsOnCloudflare, webProxySecret }: ClientAddressConfig,
): string | undefined => {
  const presented = context.req.header(WEB_PROXY_SECRET_HEADER);
  if (webProxySecret && presented && secretsMatch(presented, webProxySecret)) {
    const webClient = context.req.header(WEB_CLIENT_ADDRESS_HEADER)?.trim();
    if (isAddress(webClient)) {
      return webClient;
    }
  }
  const socketAddress = context.env?.incoming?.socket?.remoteAddress;
  const candidate = (trustProxyHeaders && proxiedAddress(context, runsOnCloudflare)) || socketAddress;
  return isAddress(candidate) ? candidate : undefined;
};
