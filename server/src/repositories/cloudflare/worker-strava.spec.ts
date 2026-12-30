import { createWorkerStravaFetch } from 'src/repositories/cloudflare/worker-strava';
import { STRAVA_SITE, StravaRepository } from 'src/repositories/strava.repository';
import { describe, expect, it, vi } from 'vitest';

const bindingFor = (answer: (url: string) => Response) => ({
  fetch: vi.fn((input: string, _init?: RequestInit) => Promise.resolve(answer(input))),
});
const redirect = (location: string) => new Response(null, { status: 307, headers: { Location: location } });
const elsewhere = [
  STRAVA_SITE.replace('https', 'http'),
  'https://www.strava.com:8443/',
  'https://strava.com/',
  'https://www.strava.com./',
  'https://evil.www.strava.com/',
  'https://www.strava.com.evil.example/',
  'https://www.strava.com@evil.example/',
  'https://evil.example/https://www.strava.com/',
  String.raw`https://evil.example\@www.strava.com/`,
  'https://www.str%D0%B0va.com/', // The second a is Cyrillic.
  'http://127.0.0.1/',
  'http://169.254.169.254/latest/meta-data/',
  'http://[::1]/',
];

describe(createWorkerStravaFetch.name, () => {
  it.each(['https://www.strava.com/api/v3/uploads', 'https://WWW.strava.com:443/oauth/token'])(
    'sends %s to Strava',
    async (url) => {
      const binding = bindingFor(() => new Response('hello'));
      const response = await createWorkerStravaFetch(binding)(url, { method: 'POST' });

      await expect(response.text()).resolves.toBe('hello');
      expect(binding.fetch).toHaveBeenCalledWith(url, { method: 'POST', redirect: 'manual' });
    },
  );

  it.each(elsewhere)('refuses %s', async (url) => {
    const binding = bindingFor(() => new Response('hello'));

    await expect(createWorkerStravaFetch(binding)(url)).rejects.toThrow('is not Strava');
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it.each(elsewhere)('does not follow a redirect to %s', async (location) => {
    const binding = bindingFor(() => redirect(location));
    const strava = new StravaRepository(createWorkerStravaFetch(binding));

    await expect(strava.checkSession('cookie')).rejects.toThrow('is not Strava');
    await expect(strava.exchangeCode('1', 'secret', 'code')).rejects.toThrow('Strava answered 307');
    expect(binding.fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://www.strava.com/upload/select',
      'https://www.strava.com/oauth/token',
    ]);
  });
});
