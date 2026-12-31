import { STRAVA_SITE, type StravaFetch } from 'src/repositories/strava.repository';

export type StravaBinding = { fetch: StravaFetch };

/**
Requests over the self-hosted server's one way out to the internet. It ends at Strava whatever host a request names, so
a request for any other one is refused here instead of being sent to Strava. Redirects are left to the caller, since
following one by itself would skip that check.
*/
export const createWorkerStravaFetch =
  (binding: StravaBinding): StravaFetch =>
  async (input, init) => {
    const { origin } = new URL(input);
    if (origin !== STRAVA_SITE) {
      throw new Error(`${origin} is not Strava`);
    }
    return binding.fetch(input, { ...init, redirect: 'manual' });
  };
