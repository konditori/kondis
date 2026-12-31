import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { API_PREFIX } from 'src/api/app';
import { createNodeServer, type createNodeApiApp } from 'src/api/node';
import { UserRole } from 'src/enum';
import type { TestApp } from 'test/medium/test-app';

export type TestServer = { baseUrl: string; close: () => Promise<void> };

export const startTestServer = async (api: ReturnType<typeof createNodeApiApp>): Promise<TestServer> => {
  const server = createNodeServer(api);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
};

/**
Creates a user, logs in over HTTP and gives the headers of the session.
*/
export const signIn = async (testApp: TestApp, baseUrl: string): Promise<Record<string, string>> => {
  const email = `user-${crypto.randomUUID()}@example.com`;
  const password = 'a sufficiently long password';
  await testApp.app.authService.create(email, 'Medium', 'User', password, UserRole.User);
  const response = await fetch(`${baseUrl}${API_PREFIX}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const { accessToken } = (await response.json()) as { accessToken: string };
  return { Authorization: `Bearer ${accessToken}` };
};
