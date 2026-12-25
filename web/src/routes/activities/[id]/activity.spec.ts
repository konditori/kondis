import { describe, expect, it, vi } from "vitest";

import { load as finishedServerLoad } from "../../activity/[id]/+page.server";
import { load as finishedPageLoad } from "../../activity/[id]/+page";
import { load as pageLoad } from "./+page";
import { load as serverLoad } from "./+page.server";

const activity = {
  id: "activity-1",
  name: '</script><script>alert("hi")</script> \u2028 🚴',
  description: null,
  strength: null,
  bestEfforts: null,
  track: {
    type: "LineString",
    coordinates: [
      [18.1, 59.3, 12.5],
      [18.2, 59.4, null],
    ],
  },
  analysis: {
    splits: [{ distance: 1000, avgHr: null }],
    route: [],
    profile: [],
  },
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const routes = [
  ["/activities/[id]", serverLoad, pageLoad],
  ["/activity/[id]", finishedServerLoad, finishedPageLoad],
] as const;

describe.each(routes)("%s", (_route, onServer, onPage) => {
  const loadOnServer = (answers: Record<string, () => Promise<Response>>) => {
    const kondisFetch = vi.fn((input: URL | string | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = Object.keys(answers).find((end) => url.endsWith(end));
      return path ? answers[path]!() : json({ message: "Not found" }, 404);
    });
    return onServer({
      params: { id: "activity-1" },
      locals: { kondisFetch },
    } as never);
  };
  const open = async (answers: Record<string, () => Promise<Response>>) =>
    onPage({ data: await loadOnServer(answers) } as never);

  it("sends the activity as one string and gives the page the same activity", async () => {
    const answers = { "/activities/activity-1": () => json(activity) };

    await expect(loadOnServer(answers)).resolves.toEqual({
      activityJson: JSON.stringify(activity),
      strengthSession: null,
    });
    await expect(open(answers)).resolves.toEqual({
      activity,
      strengthSession: null,
    });
  });

  it("keeps the sets of a strength workout", async () => {
    const workout = { ...activity, strength: { workoutId: "workout-1" } };
    const session = { blocks: [{ id: "block-1" }] };

    await expect(
      open({
        "/activities/activity-1": () => json(workout),
        "/workouts/workout-1/live": () => json(session),
      }),
    ).resolves.toEqual({ activity: workout, strengthSession: session });
  });

  it("passes on a recording that is still running", async () => {
    const liveActivity = { id: "activity-1", status: "active" };

    await expect(
      open({ "/live-activities/activity-1": () => json(liveActivity) }),
    ).resolves.toEqual({ liveActivity });
  });

  it("answers 404 for a missing activity and 503 when the API fails", async () => {
    await expect(open({})).rejects.toMatchObject({ status: 404 });
    await expect(
      open({
        "/activities/activity-1": () => json({ message: "Broken" }, 500),
      }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
