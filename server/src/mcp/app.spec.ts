import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Effect } from 'effect';
import { readBody } from 'src/api/raw-upload';
import { promiseService } from 'src/effect';
import { BadRequestError, InfrastructureError, TooManyRequestsError } from 'src/errors';
import { createMcpApp, type McpDependencies } from 'src/mcp/app';
import { requireScope, type Principal } from 'src/mcp/context';
import { McpOAuthService } from 'src/mcp/oauth';
import { RateLimitingRepository } from 'src/repositories/rate-limiting.repository';
import { ActivityQueryService } from 'src/services/activity-query.service';
import { ApiKeyService } from 'src/services/api-key.service';
import { McpPreferenceService } from 'src/services/mcp-preference.service';
import { OperationService } from 'src/services/operation.service';
import { TEST_API_USER } from 'test/api';
import { newServiceDeps } from 'test/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const principal: Principal = {
  userId: '00000000-0000-4000-8000-000000000001',
  credentialId: '00000000-0000-4000-8000-000000000002',
  scopes: new Set(['activities:read']),
};
const credential = {
  ...principal,
  credentialId: '00000000-0000-4000-8000-000000000002',
  user: { ...TEST_API_USER, id: principal.userId },
};
const dependencies = () =>
  ({
    queries: promiseService(new ActivityQueryService(newServiceDeps({}))),
    sessions: { findSession: vi.fn() },
    keys: promiseService(Object.create(ApiKeyService.prototype)),
    operations: promiseService(Object.create(OperationService.prototype)),
    oauth: promiseService(Object.create(McpOAuthService.prototype)),
    preferences: promiseService(Object.create(McpPreferenceService.prototype)),
    rateLimiting: Object.create(RateLimitingRepository.prototype),
    publicUrl: 'https://fitness.example/mcp',
    mutationsEnabled: true,
  }) as unknown as McpDependencies;

describe('MCP HTTP boundary', () => {
  beforeEach(() => {
    vi.spyOn(RateLimitingRepository.prototype, 'consume').mockResolvedValue();
    vi.spyOn(RateLimitingRepository.prototype, 'consumeCredential').mockResolvedValue();
    vi.spyOn(ApiKeyService.prototype, 'authenticate').mockImplementation((secret) =>
      Effect.succeed(secret === 'valid' ? credential : undefined),
    );
  });
  afterEach(() => vi.restoreAllMocks());

  it('connects the official HTTP client, discovers tools, reads resources and calls a tool', async () => {
    const search = vi
      .spyOn(ActivityQueryService.prototype, 'search')
      .mockReturnValue(Effect.succeed({ activities: [], nextCursor: null, units: {} as never }));
    const app = createMcpApp(dependencies());
    const client = new Client({ name: 'integration-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL('https://fitness.example/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer valid' } },
      fetch: async (input, init) => app.fetch(new Request(input, init)),
    });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain('summarize_training');
      expect(tools.tools.map((tool) => tool.name)).toContain('update_activity');
      const result = await client.callTool({ name: 'search_activities', arguments: { limit: 5 } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ data: { activities: [] }, calculationVersion: '1' });
      expect(search).toHaveBeenCalledWith(credential, { limit: 5 });
      const definitions = await client.readResource({ uri: 'kondis://metrics' });
      expect(definitions.contents[0]).toMatchObject({ mimeType: 'application/json' });
      const prompt = await client.getPrompt({
        name: 'weekly_training_review',
        arguments: { request: 'Review last week' },
      });
      expect(prompt.messages).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it('discovers unavailable tools and challenges clients for incremental permissions', async () => {
    const app = createMcpApp(dependencies());
    const request = (name: string, arguments_: Record<string, unknown>) =>
      app.request('https://fitness.example/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: arguments_ } }),
      });

    const tools = await app.request('https://fitness.example/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const catalog = await tools.json();
    expect(catalog.result.tools.map((tool: { name: string }) => tool.name)).toContain('update_activity');

    const write = await request('update_activity', {});
    expect(write.status).toBe(403);
    expect(write.headers.get('WWW-Authenticate')).toContain('scope="activities:read activities:write"');
    expect(await write.json()).toMatchObject({ scopes: ['activities:write'] });

    const location = await request('get_activity_streams', { types: ['latitude'] });
    expect(location.status).toBe(403);
    expect(location.headers.get('WWW-Authenticate')).toContain('scope="activities:read location:read"');

    vi.spyOn(OperationService.prototype, 'scopeFor').mockReturnValue(Effect.succeed('activities:import'));
    const operation = await request('get_operation', { id: '00000000-0000-4000-8000-000000000003' });
    expect(operation.status).toBe(403);
    expect(operation.headers.get('WWW-Authenticate')).toContain('scope="activities:read activities:import"');
  });

  it('rejects invalid credentials and advertises OAuth discovery', async () => {
    const app = createMcpApp(dependencies());
    const response = await app.request('https://fitness.example/mcp', {
      method: 'POST',
      headers: { Cookie: 'kondis_session=valid' },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource/mcp');
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const metadata = await app.request('https://fitness.example/.well-known/oauth-authorization-server');
    expect(await metadata.json()).toMatchObject({ code_challenge_methods_supported: ['S256'] });
  });

  it('counts a request against the user and the credential before reading it', async () => {
    const consume = vi.mocked(RateLimitingRepository.prototype.consumeCredential);
    consume.mockRejectedValueOnce(new TooManyRequestsError({ message: 'Too many attempts', retryAfterSeconds: 7 }));
    const app = createMcpApp(dependencies());

    const response = await app.request('https://fitness.example/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid' },
      body: '{',
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('7');
    expect(consume).toHaveBeenCalledExactlyOnceWith(
      credential.credentialId,
      { clientId: principal.userId, options: { label: 'McpUser', maxAttempts: 240, windowMs: 60_000 } },
      { clientId: credential.credentialId, options: { label: 'McpCredential', maxAttempts: 120, windowMs: 60_000 } },
    );
  });

  it('isolates public OAuth rate limits by endpoint and trusted client address', async () => {
    const consume = vi.mocked(RateLimitingRepository.prototype.consume);
    const app = createMcpApp({ ...dependencies(), trustProxyHeaders: true });
    const request = (path: string, address: string, method = 'GET') =>
      app.request(`https://fitness.example${path}`, {
        method,
        headers: { 'X-Forwarded-For': address },
      });

    await request('/oauth/authorize', '198.51.100.1');
    await request('/oauth/token', '198.51.100.1', 'POST');
    await request('/oauth/authorize', '198.51.100.2');

    expect(consume.mock.calls.map(([clientId]) => clientId)).toEqual([
      'Authorize:198.51.100.1',
      'Token:198.51.100.1',
      'Authorize:198.51.100.2',
    ]);
  });

  it('keys OAuth rate limits by the web-tier address and never pools unidentified callers per client', async () => {
    const consume = vi.mocked(RateLimitingRepository.prototype.consume);
    const webProxySecret = 'w'.repeat(64);
    const app = createMcpApp({ ...dependencies(), trustProxyHeaders: false, webProxySecret });
    const request = (headers: Record<string, string>) =>
      app.request('https://fitness.example/oauth/authorize', { headers });

    await request({ 'X-Kondis-Client-Address': '203.0.113.7', 'X-Kondis-Web-Proxy-Secret': webProxySecret });
    await request({ 'X-Kondis-Client-Address': '203.0.113.7', 'X-Kondis-Web-Proxy-Secret': 'guessed-secret' });

    expect(consume.mock.calls.map(([clientId, options]) => [clientId, options.maxAttempts])).toEqual([
      ['Authorize:203.0.113.7', 60],
      ['Authorize:unidentified', 600],
    ]);
  });

  it('answers invalid_grant only for a grant that is wrong, and logs a fault of its own', async () => {
    const logged = vi.spyOn(console, 'error').mockReturnValue();
    const exchange = vi.spyOn(McpOAuthService.prototype, 'exchange');
    const app = createMcpApp(dependencies());
    const request = (body: string) => app.request('https://fitness.example/oauth/token', { method: 'POST', body });

    exchange.mockReturnValueOnce(Effect.fail(new BadRequestError({ message: 'invalid_grant' })));
    const wrong = await request('grant_type=refresh_token');
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: 'invalid_grant' });

    const oversized = await request('x'.repeat(17 * 1024));
    expect(oversized.status).toBe(413);
    expect(logged).not.toHaveBeenCalled();

    const fault = new Error('database is down');
    exchange.mockReturnValueOnce(Effect.fail(InfrastructureError.from(fault)));
    const failed = await request('grant_type=refresh_token');
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ message: 'Internal server error' });
    expect(logged).toHaveBeenCalledExactlyOnceWith(fault);
  });

  it('rejects origins, host rebinding, oversized and batch requests', async () => {
    const app = createMcpApp(dependencies());
    for (const headers of [
      new Headers({ Origin: 'https://attacker.example' }),
      new Headers({ Host: 'attacker.example' }),
    ]) {
      const response = await app.request('https://fitness.example/mcp', { method: 'POST', headers });
      expect(response.status).toBe(403);
    }
    for (const [body, status] of [
      ['x'.repeat(65 * 1024), 413],
      ['[]', 400],
      ['{', 400],
    ] as const) {
      const response = await app.request('https://fitness.example/mcp', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid' },
        body,
      });
      expect(response.status).toBe(status);
    }
  });

  it.each([undefined, 'https://fitness.example/mcp'])(
    'manages API keys from any address of the web app with the MCP address %s',
    async (publicUrl) => {
      const create = vi
        .spyOn(ApiKeyService.prototype, 'create')
        .mockReturnValue(Effect.succeed({ id: 'key' } as never));
      const revoke = vi.spyOn(ApiKeyService.prototype, 'revoke').mockReturnValue(Effect.succeed(undefined as never));
      const findSession = vi.fn().mockResolvedValue({ user: credential.user });
      const app = createMcpApp({ ...dependencies(), publicUrl, sessions: { findSession } });
      const send = async (method: string, path: string, type: string, body?: string) => {
        const response = await app.request(`https://kondis.lan:2293/api/v1/connections${path}`, {
          method,
          headers: { Origin: 'https://kondis.lan:2293', Cookie: 'kondis_session=session', 'Content-Type': type },
          body,
        });
        return response.status;
      };
      const key = JSON.stringify({ name: 'Script', scopes: ['activities:read'], expiresInDays: 30 });

      await expect(send('POST', '', 'application/json', key)).resolves.toBe(201);
      expect(create).toHaveBeenCalledOnce();
      await expect(send('DELETE', `/${principal.credentialId}`, 'application/json')).resolves.toBe(204);
      expect(revoke).toHaveBeenCalledOnce();

      // A form on another site can only send types that are not JSON.
      await expect(send('POST', '', 'text/plain', key)).resolves.toBe(400);
      findSession.mockResolvedValue(undefined);
      await expect(send('POST', '', 'application/json', key)).resolves.toBe(401);
      expect(create).toHaveBeenCalledOnce();
    },
  );

  it('allows demo reads over POST and hides every mutation', async () => {
    const app = createMcpApp({ ...dependencies(), demoMode: true, demoUserId: principal.userId });
    const response = await app.request('https://fitness.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    const names = body.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain('search_activities');
    expect(names).not.toContain('create_manual_activity');
    expect(names).not.toContain('start_activity_import');
    // Every tool it lists is one the demo may call.
    for (const name of names) {
      const call = await app.request('https://fitness.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
      });
      expect(call.status, name).toBe(200);
    }
    const upload = await app.request('https://fitness.example/mcp/uploads', { method: 'POST' });
    expect(upload.status).toBe(403);
  });

  it('enforces location and write scopes in services independently of discovery', () => {
    expect(() => requireScope(principal, 'location:read')).toThrow('location:read');
    expect(() =>
      requireScope({ ...principal, demo: true, scopes: new Set(['activities:write']) }, 'activities:write'),
    ).toThrow();
  });

  it('bounds streamed request bodies without trusting Content-Length', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(20));
        controller.close();
      },
    });
    await expect(
      readBody(
        new Request('https://fitness.example', { method: 'POST', body: stream, duplex: 'half' } as RequestInit),
        10,
      ),
    ).rejects.toThrow();
  });
});
