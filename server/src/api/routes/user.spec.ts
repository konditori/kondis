import { describe, expect, it, vi } from 'vitest';

import { createApiApp } from 'src/api/app';
import { UserRole } from 'src/enum';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const AVATAR_OWNER_ID = '00000000-0000-4000-8000-000000000002';
const ADMIN_USER = { ...TEST_API_USER, role: UserRole.Admin };

describe('API user read routes', () => {
  it('keeps the user list restricted to administrators', async () => {
    const all = vi.fn(() => Promise.resolve([]));
    const response = await createApiApp(newApiDependencies({ users: { ...newApiUsers(), all } })).request('/users', {
      headers: apiAuthHeaders(),
    });

    expect(response.status).toBe(403);
    expect(all).not.toHaveBeenCalled();
  });

  it('removes password hashes from the administrator user list', async () => {
    const all = vi.fn(() =>
      Promise.resolve([
        {
          id: TEST_API_USER.id,
          email: TEST_API_USER.email,
          password_hash: 'secret',
          role: UserRole.User,
          avatar_path: 'avatars/me.webp',
        },
      ]),
    );
    const response = await createApiApp(newApiDependencies({ users: { ...newApiUsers(), all } })).request('/users', {
      headers: apiAuthHeaders(ADMIN_USER),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      {
        id: TEST_API_USER.id,
        email: TEST_API_USER.email,
        role: 'user',
        avatar_path: 'avatars/me.webp',
        avatarUrl: `/api/v1/users/${TEST_API_USER.id}/avatar?v=0`,
      },
    ]);
  });

  it('streams avatar bytes with the existing response headers', async () => {
    const lastModified = new Date('2026-08-20T12:00:00Z');
    const avatarFile = vi.fn(() =>
      Promise.resolve({
        id: AVATAR_OWNER_ID,
        avatar_path: 'avatars/profile.webp',
        avatar_mime_type: 'image/webp',
        avatar_size: 600,
      }),
    );
    const avatarAbsolutePath = vi.fn((path: string) => `/data/${path}`);
    const close = vi.fn(() => Promise.resolve());
    const stream = vi.fn(() => new Uint8Array(Buffer.from('avatar')));
    const open = vi.fn(() => Promise.resolve({ size: 6, lastModified, close, stream }));
    const app = createApiApp(
      newApiDependencies({
        files: { open },
        userService: { avatarAbsolutePath, avatarFile },
        users: newApiUsers(),
      }),
    );
    const response = await app.request(`/users/${AVATAR_OWNER_ID}/avatar`, { headers: apiAuthHeaders() });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('avatar');
    expect(response.headers.get('Content-Type')).toBe('image/webp');
    expect(response.headers.get('Content-Length')).toBe('6');
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Last-Modified')).toBe(lastModified.toUTCString());
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(avatarFile).toHaveBeenCalledWith(AVATAR_OWNER_ID, TEST_API_USER.id);
    expect(open).toHaveBeenCalledExactlyOnceWith('/data/avatars/profile-256-600.webp', { metadataOnly: false });
    expect(stream).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
    expect(close).not.toHaveBeenCalled();

    stream.mockClear();
    open.mockClear();
    const headResponse = await app.request(`/users/${AVATAR_OWNER_ID}/avatar`, {
      method: 'HEAD',
      headers: apiAuthHeaders(),
    });
    expect(headResponse.status).toBe(200);
    expect(headResponse.headers.get('Content-Length')).toBe('6');
    expect(stream).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith('/data/avatars/profile-256-600.webp', { metadataOnly: true });
  });

  it.each([
    ['avatars/me.0123456789ab.webp', '?v=0123456789ab', true],
    ['avatars/me.0123456789ab.webp', '?v=ba9876543210', false],
    ['avatars/me.0123456789ab.webp', '', false],
    // From before each picture had a name of its own.
    ['avatars/me.webp', '?v=0', true],
    ['avatars/me.webp', '', false],
  ])('lets %s be kept without asking again only for its own address, here %s', async (path, query, kept) => {
    const app = createApiApp(
      newApiDependencies({
        files: {
          open: () =>
            Promise.resolve({
              size: 6,
              lastModified: new Date('2026-08-20T12:00:00Z'),
              close: () => Promise.resolve(),
              stream: () => new Uint8Array(Buffer.from('avatar')),
            }),
        },
        userService: {
          avatarAbsolutePath: (path: string) => path,
          avatarFile: () =>
            Promise.resolve({
              id: AVATAR_OWNER_ID,
              avatar_path: path,
              avatar_mime_type: 'image/webp',
              avatar_size: 600,
            }),
        },
        users: newApiUsers(),
      }),
    );
    const response = await app.request(`/users/${AVATAR_OWNER_ID}/avatar${query}`, { headers: apiAuthHeaders() });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(
      kept ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    );
  });

  it('serves the picture itself while it has no small copy, and answers 404 without either', async () => {
    const lastModified = new Date('2026-08-20T12:00:00Z');
    const stored = new Set(['avatars/profile.jpg']);
    const open = vi.fn((path: string) =>
      stored.has(path)
        ? Promise.resolve({
            size: path.length,
            lastModified,
            close: () => Promise.resolve(),
            stream: () => new Uint8Array(Buffer.from(path)),
          })
        : Promise.reject(Object.assign(new Error('no such file'), { code: 'ENOENT' })),
    );
    const avatar = { id: AVATAR_OWNER_ID, avatar_path: 'avatars/profile.jpg', avatar_mime_type: 'image/jpeg' };
    const app = createApiApp(
      newApiDependencies({
        files: { open },
        userService: {
          avatarAbsolutePath: (path: string) => path,
          avatarFile: () => Promise.resolve({ ...avatar, avatar_size: 600 }),
        },
        users: newApiUsers(),
      }),
    );
    const get = (headers = {}) =>
      app.request(`/users/${AVATAR_OWNER_ID}/avatar`, { headers: { ...apiAuthHeaders(), ...headers } });

    const large = await get();
    expect(large.status).toBe(200);
    expect(large.headers.get('Content-Type')).toBe('image/jpeg');
    expect(await large.text()).toBe('avatars/profile.jpg');
    const unchanged = await get({ 'If-Modified-Since': lastModified.toUTCString() });
    expect(unchanged.status).toBe(304);

    stored.add('avatars/profile-256-600.webp');
    const small = await get();
    expect(small.headers.get('Content-Type')).toBe('image/webp');
    expect(await small.text()).toBe('avatars/profile-256-600.webp');

    stored.clear();
    const missing = await get();
    expect(missing.status).toBe(404);
  });
});
