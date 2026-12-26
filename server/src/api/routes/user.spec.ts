import { describe, expect, it, vi } from 'vitest';

import { createApiApp, createOpenApiDocument } from 'src/api/app';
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
        },
      ]),
    );
    const response = await createApiApp(newApiDependencies({ users: { ...newApiUsers(), all } })).request('/users', {
      headers: apiAuthHeaders(ADMIN_USER),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ id: TEST_API_USER.id, email: TEST_API_USER.email, role: 'user' }]);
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
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=3600');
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

  it('documents avatar files as full or partial binary responses', () => {
    const document = createOpenApiDocument(createApiApp(newApiDependencies()));
    const responses = document.paths['/users/{id}/avatar']?.get?.responses;
    const binaryContent = {
      'image/*': { schema: { type: 'string', format: 'binary' } },
    };

    expect(responses).toEqual({
      200: { description: 'Profile picture', content: binaryContent },
      206: { description: 'Requested profile picture byte range', content: binaryContent },
      304: { description: 'Profile picture was not modified' },
      404: { description: 'Profile picture does not exist' },
      416: { description: 'Requested byte range is not satisfiable' },
    });
  });
});
