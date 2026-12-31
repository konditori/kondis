import { readFile } from 'node:fs/promises';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { API_PREFIX } from 'src/api/app';
import { createNodeApiApp } from 'src/api/node';
import type { ApplicationComposition } from 'src/composition.node';
import { promiseService } from 'src/effect';
import { createMcpApp } from 'src/mcp/app';
import type { Scope } from 'src/mcp/context';
import { McpOAuthService } from 'src/mcp/oauth';
import { McpCredentialRepository } from 'src/repositories/mcp-credential.repository';
import { McpOAuthRepository } from 'src/repositories/mcp-oauth.repository';
import { PostgresTransactionRepository } from 'src/repositories/postgres-transaction.repository';
import type { KondisDatabase } from 'src/types';
import { createMediumFactory } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { startTestServer, type TestServer } from 'test/medium/test-server';
import { activityFixtures } from 'test/medium/utils';

const MCP_URL = 'https://fitness.example/mcp';
const API_URL = 'https://fitness.example/api/v1';

// The composition reads KONDIS_MCP_PUBLIC_URL from the environment; shadow it without touching process.env.
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const withPublicUrl = (app: ApplicationComposition): ApplicationComposition => ({
  ...app,
  configRepository: Object.create(app.configRepository, { mcpPublicUrl: { value: MCP_URL } }),
});

describe('REST API with API keys and OAuth tokens', () => {
  let db: KondisDatabase;
  let testApp: TestApp;
  let api: ReturnType<typeof createNodeApiApp>;

  const newKey = async (userId: string, scopes: Scope[]) => {
    const key = await testApp.app.apiKeyService.create(userId, { name: 'Zwift rides', scopes, expiresInDays: 1 });
    return { Authorization: `Bearer ${key.secret}` };
  };

  const newOAuth = () =>
    promiseService(
      new McpOAuthService(
        new McpOAuthRepository(db),
        new McpCredentialRepository(db),
        new PostgresTransactionRepository(db),
        MCP_URL,
      ),
    );

  const newMcpApp = (oauth = newOAuth()) =>
    createMcpApp({
      queries: testApp.app.activityQueryService,
      sessions: testApp.app.authCredentialRepository,
      keys: testApp.app.apiKeyService,
      operations: testApp.app.mcpOperationService,
      oauth,
      preferences: testApp.app.mcpPreferenceService,
      rateLimiting: testApp.app.rateLimitingRepository,
      publicUrl: MCP_URL,
    });

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    api = createNodeApiApp(withPublicUrl(testApp.app));
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  it('enforces route scopes for a stored API key and keeps session-only routes closed', async () => {
    const factory = createMediumFactory(db);
    const owner = await factory.newUser();
    const other = await factory.newUser();
    await factory.newActivity(owner.id, new Date('2026-03-29T08:00:00Z'), 'Owner ride');
    await factory.newActivity(other.id, new Date('2026-03-29T08:00:00Z'), 'Other ride');

    const readOnly = await newKey(owner.id, ['activities:read']);
    const withLocation = await newKey(owner.id, ['activities:read', 'location:read', 'profile:read']);

    const denied = await api.request('/activities', { headers: readOnly });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ scopes: ['location:read'] });

    const listed = await api.request('/activities', { headers: withLocation });
    expect(listed.status).toBe(200);
    const { activities } = (await listed.json()) as { activities: { name: string }[] };
    expect(activities.map((activity) => activity.name)).toEqual(['Owner ride']);

    const me = await api.request('/auth/me', { headers: withLocation });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: owner.id });

    for (const [method, path] of [
      ['GET', '/feed'],
      ['POST', '/auth/logout'],
      ['GET', '/strength/workouts'],
    ]) {
      const response = await api.request(path, { method, headers: withLocation });
      expect(response.status, `${method} ${path}`).toBe(403);
    }

    const connections = await testApp.app.apiKeyService.list(owner.id);
    await testApp.app.apiKeyService.revoke(owner.id, connections[0]!.id);
    await testApp.app.apiKeyService.revoke(owner.id, connections[1]!.id);
    expect(await api.request('/auth/me', { headers: withLocation })).toHaveProperty('status', 401);
  });

  it('limits a key to its allowed IP ranges', async () => {
    const owner = await createMediumFactory(db).newUser();
    const keys = testApp.app.apiKeyService;
    const limited = await keys.create(owner.id, {
      name: 'Office',
      scopes: ['profile:read'],
      expiresInDays: 1,
      allowedIps: ['203.0.113.0/24', '2001:DB8::/32'],
    });
    const open = await keys.create(owner.id, { name: 'Anywhere', scopes: ['profile:read'], expiresInDays: 1 });

    await expect(keys.authenticate(limited.secret, API_URL, '203.0.113.9')).resolves.toMatchObject({
      userId: owner.id,
    });
    await expect(keys.authenticate(limited.secret, API_URL, '::ffff:203.0.113.9')).resolves.toMatchObject({
      userId: owner.id,
    });
    await expect(keys.authenticate(limited.secret, API_URL, '2001:db8::5')).resolves.toMatchObject({
      userId: owner.id,
    });
    await expect(keys.authenticate(limited.secret, API_URL, '198.51.100.1')).rejects.toThrow('IP address');
    await expect(keys.authenticate(limited.secret, API_URL)).rejects.toThrow('IP address');
    await expect(keys.authenticate(open.secret, API_URL)).resolves.toMatchObject({ userId: owner.id });

    const listed = await keys.list(owner.id);
    const office = listed.find((connection) => connection.name === 'Office');
    expect(office).toMatchObject({ allowedIps: ['203.0.113.0/24', '2001:db8::/32'] });

    // This server trusts no proxy headers, so the REST API knows no address and refuses the limited key.
    const refused = await api.request('/auth/me', { headers: bearer(limited.secret) });
    expect(refused.status).toBe(403);
    expect(await api.request('/auth/me', { headers: bearer(open.secret) })).toHaveProperty('status', 200);

    await expect(
      keys.create(owner.id, { name: 'Bad', scopes: ['profile:read'], expiresInDays: 1, allowedIps: ['10.0.0.0/33'] }),
    ).rejects.toThrow('10.0.0.0/33 is not an IP address or CIDR range');
  });

  it('accepts OAuth tokens only on the resource they were issued for', async () => {
    const owner = await createMediumFactory(db).newUser();
    const oauth = newOAuth();
    const client = await oauth.register({
      client_name: 'zluggish',
      redirect_uris: ['https://zluggish.example/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    const verifier = 'v'.repeat(64);
    const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString(
      'base64url',
    );
    const issue = async (resource: string) => {
      const request = {
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0]!,
        response_type: 'code' as const,
        code_challenge_method: 'S256' as const,
        code_challenge: challenge,
        resource,
        scope: 'profile:read',
        state: 'state',
      };
      expect(await oauth.validate(request)).toMatchObject({ audience: resource === API_URL ? 'api' : 'mcp' });
      const code = new URL(await oauth.authorize(owner.id, request, true)).searchParams.get('code')!;
      const form = {
        grant_type: 'authorization_code',
        client_id: client.client_id,
        redirect_uri: request.redirect_uri,
        code_verifier: verifier,
        code,
      };
      // A code issued for one resource cannot be redeemed for the other.
      await expect(oauth.exchange({ ...form, resource: resource === API_URL ? MCP_URL : API_URL })).rejects.toThrow();
      return oauth.exchange({ ...form, resource });
    };

    const forApi = await issue(API_URL);
    const forMcp = await issue(MCP_URL);
    const mcp = newMcpApp(oauth);
    const mcpRequest = (token: string) =>
      mcp.request(MCP_URL, {
        method: 'POST',
        headers: {
          ...bearer(token),
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

    expect(await api.request('/auth/me', { headers: bearer(forApi.access_token) })).toHaveProperty('status', 200);
    expect(await api.request('/auth/me', { headers: bearer(forMcp.access_token) })).toHaveProperty('status', 401);
    expect(await mcpRequest(forMcp.access_token)).toHaveProperty('status', 200);
    expect(await mcpRequest(forApi.access_token)).toHaveProperty('status', 401);

    // Refreshing keeps the audience: an API refresh token cannot mint an MCP token.
    await expect(
      oauth.exchange({
        grant_type: 'refresh_token',
        client_id: client.client_id,
        resource: MCP_URL,
        refresh_token: forApi.refresh_token,
      }),
    ).rejects.toThrow();
    const refreshed = await oauth.exchange({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      resource: API_URL,
      refresh_token: forApi.refresh_token,
    });
    expect(await api.request('/auth/me', { headers: bearer(refreshed.access_token) })).toHaveProperty('status', 200);

    const metadata = await mcp.request('https://fitness.example/.well-known/oauth-protected-resource/api/v1');
    expect(await metadata.json()).toMatchObject({
      resource: API_URL,
      authorization_servers: ['https://fitness.example'],
      scopes_supported: expect.arrayContaining(['activities:import']),
    });
  });

  it('returns only the activities of the key owner through the MCP client', async () => {
    const factory = createMediumFactory(db);
    const owner = await factory.newUser();
    const other = await factory.newUser();
    await factory.newActivity(owner.id, new Date('2026-03-29T08:00:00Z'), 'Owner run');
    await factory.newActivity(other.id, new Date('2026-03-29T08:00:00Z'), 'Other run');
    const mcp = newMcpApp();
    // The client also asks for an event stream without waiting for it. Closing the database under a request that is
    // still connecting never finishes.
    const requests: Promise<Response>[] = [];
    const client = new Client({ name: 'medium-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
      requestInit: { headers: await newKey(owner.id, ['activities:read']) },
      fetch: (input, init) => {
        const response = Promise.resolve(mcp.fetch(new Request(input, init)));
        requests.push(response);
        return response;
      },
    });

    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain('search_activities');
      const result = await client.callTool({ name: 'search_activities', arguments: { limit: 10 } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        data: { activities: [expect.objectContaining({ name: 'Owner run' })] },
      });
    } finally {
      await client.close();
      await Promise.allSettled(requests);
    }
  });

  describe('activity file upload', () => {
    let server: TestServer;

    beforeEach(async () => {
      server = await startTestServer(api);
    });

    afterEach(() => server.close());

    const upload = async (headers: Record<string, string>) => {
      const form = new FormData();
      const { filename, path } = activityFixtures.hindasRun;
      form.append('file', new Blob([await readFile(path)]), filename);
      return fetch(`${server.baseUrl}${API_PREFIX}/upload/activity`, { method: 'POST', headers, body: form });
    };

    it('imports a FIT file sent with an activities:import key', async () => {
      const owner = await createMediumFactory(db).newUser();

      const denied = await upload(await newKey(owner.id, ['activities:read']));
      expect(denied.status).toBe(403);

      const importKey = await newKey(owner.id, ['activities:import']);
      const response = await upload(importKey);
      expect(response.status).toBe(201);
      const { uploadId } = (await response.json()) as { uploadId: string };

      // The same key can follow the upload it created.
      const status = await fetch(`${server.baseUrl}${API_PREFIX}/uploads/${uploadId}`, { headers: importKey });
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ uploadId });
      await expect
        .poll(() => db.selectFrom('upload').select(['user_id', 'original_name']).execute(), { timeout: 20_000 })
        .toEqual([{ user_id: owner.id, original_name: activityFixtures.hindasRun.filename }]);
    });
  });
});
