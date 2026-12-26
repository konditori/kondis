import { describe, expect, it, vi } from 'vitest';

import { createApiApp } from 'src/api/app';
import { ActivityType } from 'src/enum';
import { apiAuthHeaders, newApiDependencies, newApiUsers, TEST_API_USER } from 'test/api';

const PERSON_ID = '00000000-0000-4000-8000-000000000002';
const ACTIVITY_ID = '00000000-0000-4000-8000-000000000003';
const COMMENT_ID = '00000000-0000-4000-8000-000000000004';
const emptyActivityPage = () => ({ activities: [], nextCursor: null, total: 0 });

describe('API social read routes', () => {
  it('delegates every social read with the authenticated viewer and parsed inputs', async () => {
    const people = vi.fn(() => Promise.resolve([]));
    const person = vi.fn(() =>
      Promise.resolve({
        user: { id: PERSON_ID, firstName: 'Other', lastName: 'User', avatarUrl: null },
        relation: {
          following: false,
          incomingRequest: false,
          outgoingRequest: false,
          blockedByViewer: false,
          blockedViewer: false,
        },
      }),
    );
    const profileActivities = vi.fn(() => Promise.resolve(emptyActivityPage()));
    const requests = vi.fn(() => Promise.resolve([]));
    const feed = vi.fn(() => Promise.resolve(emptyActivityPage()));
    const likers = vi.fn(() => Promise.resolve([]));
    const notifications = vi.fn(() => Promise.resolve({ notifications: [], unreadCount: 0 }));
    const comments = vi.fn(() => Promise.resolve({ comments: [], nextCursor: null }));
    const app = createApiApp(
      newApiDependencies({
        activities: { feed, profileActivities },
        social: { comments, likers, notifications, people, person, requests },
        users: newApiUsers(),
      }),
    );
    const request = (path: string) => app.request(path, { headers: apiAuthHeaders() });

    const peopleResponse = await request('/people?query=runner');
    expect(peopleResponse.status).toBe(200);
    expect(people).toHaveBeenCalledWith(TEST_API_USER.id, 'runner');

    const personResponse = await request(`/people/${PERSON_ID}`);
    expect(personResponse.status).toBe(200);
    expect(person).toHaveBeenCalledWith(TEST_API_USER.id, PERSON_ID);

    const activitiesResponse = await request(`/people/${PERSON_ID}/activities?limit=7`);
    expect(activitiesResponse.status).toBe(200);
    expect(profileActivities).toHaveBeenCalledWith(TEST_API_USER.id, PERSON_ID, {
      limit: 7,
      tagMatch: 'any',
    });

    const trackless = await request(`/people/${PERSON_ID}/activities?track=none`);
    expect(trackless.status).toBe(200);
    expect(profileActivities).toHaveBeenLastCalledWith(TEST_API_USER.id, PERSON_ID, {
      limit: 50,
      tagMatch: 'any',
      track: 'none',
    });

    const requestsResponse = await request('/follow-requests?direction=outgoing');
    expect(requestsResponse.status).toBe(200);
    expect(requests).toHaveBeenCalledWith(TEST_API_USER.id, 'outgoing');

    const feedResponse = await request('/feed');
    expect(feedResponse.status).toBe(200);
    expect(feed).toHaveBeenCalledWith(TEST_API_USER.id, { limit: 50, tagMatch: 'any' });

    const likersResponse = await request(`/activities/${ACTIVITY_ID}/likes`);
    expect(likersResponse.status).toBe(200);
    expect(likers).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id);

    const notificationsResponse = await request('/notifications?limit=5');
    expect(notificationsResponse.status).toBe(200);
    expect(notifications).toHaveBeenCalledWith(TEST_API_USER.id, 5);

    const commentsResponse = await request(`/activities/${ACTIVITY_ID}/comments?cursor=${COMMENT_ID}&limit=6`);
    expect(commentsResponse.status).toBe(200);
    expect(comments).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id, COMMENT_ID, 6);
  });

  it('preserves omitted limits and rejects malformed or out-of-range limits', async () => {
    const notifications = vi.fn(() => Promise.resolve({ notifications: [], unreadCount: 0 }));
    const comments = vi.fn(() => Promise.resolve({ comments: [], nextCursor: null }));
    const app = createApiApp(
      newApiDependencies({
        social: { comments, notifications },
        users: newApiUsers(),
      }),
    );
    const request = (path: string) => app.request(path, { headers: apiAuthHeaders() });

    const notificationsResponse = await request('/notifications');
    expect(notificationsResponse.status).toBe(200);
    expect(notifications).toHaveBeenCalledWith(TEST_API_USER.id, undefined);
    const commentsResponse = await request(`/activities/${ACTIVITY_ID}/comments`);
    expect(commentsResponse.status).toBe(200);
    expect(comments).toHaveBeenCalledWith(ACTIVITY_ID, TEST_API_USER.id, undefined, undefined);
    const firstCommentsResponse = await request(`/activities/${ACTIVITY_ID}/comments?cursor=&limit=50`);
    expect(firstCommentsResponse.status).toBe(200);
    expect(comments).toHaveBeenLastCalledWith(ACTIVITY_ID, TEST_API_USER.id, undefined, 50);

    for (const limit of ['nope', '0', '-1', '1.5', '51']) {
      const invalidNotifications = await request(`/notifications?limit=${limit}`);
      expect(invalidNotifications.status, limit).toBe(400);
      const invalidComments = await request(`/activities/${ACTIVITY_ID}/comments?limit=${limit}`);
      expect(invalidComments.status, limit).toBe(400);
    }
    expect(notifications).toHaveBeenCalledTimes(1);
    expect(comments).toHaveBeenCalledTimes(2);
  });

  it.each([
    '/people/me',
    '/activities/1/likes',
    '/activities/1/comments',
    `/activities/${ACTIVITY_ID}/comments?cursor=1`,
  ])('answers 400 for the malformed id in %s', async (path) => {
    const read = vi.fn(() => Promise.reject(new Error('read with a malformed id')));
    const app = createApiApp(
      newApiDependencies({ social: { comments: read, likers: read, person: read }, users: newApiUsers() }),
    );

    const response = await app.request(path, { headers: apiAuthHeaders() });

    expect(response.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });

  it('sends month totals and records for a person, with the viewer and time zone', async () => {
    const profileTotals = vi.fn(() =>
      Promise.resolve({
        months: [
          { month: '2026-12', sport: ActivityType.Run, count: 2, distance: 10_000, movingTime: 3000, volumeKg: 0 },
        ],
      }),
    );
    const profileEnduranceRecords = vi.fn(() =>
      Promise.resolve({
        run5k: {
          activityId: ACTIVITY_ID,
          activityName: 'Parkrun',
          startedAt: '2026-12-05T09:00:00.000Z',
          value: 1234,
        },
        longestRide: null,
      }),
    );
    const profileBests = vi.fn(() => Promise.resolve([]));
    const app = createApiApp(
      newApiDependencies({
        activities: { profileEnduranceRecords, profileTotals },
        strength: { profileBests },
        users: newApiUsers(),
      }),
    );
    const request = (path: string) => app.request(path, { headers: apiAuthHeaders() });

    const totalsResponse = await request(`/people/${PERSON_ID}/activities/totals?timeZone=Europe%2FStockholm`);
    expect(totalsResponse.status).toBe(200);
    expect(profileTotals).toHaveBeenCalledWith(TEST_API_USER.id, PERSON_ID, { timeZone: 'Europe/Stockholm' });
    await expect(totalsResponse.json()).resolves.toMatchObject({ months: [{ month: '2026-12', count: 2 }] });

    const defaultZone = await request(`/people/${PERSON_ID}/activities/totals`);
    expect(defaultZone.status).toBe(200);
    expect(profileTotals).toHaveBeenLastCalledWith(TEST_API_USER.id, PERSON_ID, { timeZone: 'UTC' });
    const unknownZone = await request(`/people/${PERSON_ID}/activities/totals?timeZone=Mars%2FOlympus`);
    expect(unknownZone.status).toBe(400);

    const recordsResponse = await request(`/people/${PERSON_ID}/records`);
    expect(recordsResponse.status).toBe(200);
    expect(profileEnduranceRecords).toHaveBeenCalledWith(TEST_API_USER.id, PERSON_ID);
    expect(profileBests).toHaveBeenCalledWith(TEST_API_USER.id, PERSON_ID);
    await expect(recordsResponse.json()).resolves.toEqual({
      run5k: { activityId: ACTIVITY_ID, activityName: 'Parkrun', startedAt: '2026-12-05T09:00:00.000Z', value: 1234 },
      longestRide: null,
      lifts: [],
    });
  });
});
