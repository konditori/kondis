import { describe, expect, it, vi } from "vitest";

import { load as pageLoad } from "./+page";
import { load as serverLoad } from "./+page.server";

const history = {
  sport: "run",
  type: "5k",
  valueKind: "duration",
  higherIsBetter: false,
  distance: 5000,
  duration: null,
  options: [{ type: "5k", valueKind: "duration" }],
  efforts: [
    {
      activityId: "3a7fe537-14fb-4714-b4a4-8ba4b6491582",
      activityName: '</script> \u2028 "🏃"',
      sport: "run",
      startedAt: "2008-05-06T09:04:53.000Z",
      elapsedTime: 1644.4916387959865,
      value: 1644.4916387959865,
      overallRank: 1,
      year: 2008,
      yearRank: 1,
    },
  ],
};

const loadOnServer = (body: unknown, status = 200, sport = "run") => {
  const depends = vi.fn();
  const data = serverLoad({
    depends,
    locals: {
      kondisFetch: () => Promise.resolve(Response.json(body, { status })),
    },
    params: { sport, distance: "5k" },
  } as never);
  return Promise.resolve(data).then((sent) => ({ sent: sent!, depends }));
};

const loadOnPage = (sent: unknown) => pageLoad({ data: sent } as never);

describe("/best-efforts/[sport]/[distance]", () => {
  it("shows the history that the API sent", async () => {
    const { sent, depends } = await loadOnServer(history);

    expect(loadOnPage(sent)).toStrictEqual({ history, unavailable: false });
    expect(depends).toHaveBeenCalledWith("kondis:best-efforts");
  });

  it("tells a tab from before the history was packed that it could not be loaded", async () => {
    const { sent } = await loadOnServer(history);
    expect(sent).toMatchObject({ history: null, unavailable: true });
  });

  it("says that the history could not be loaded", async () => {
    const { sent } = await loadOnServer({}, 503);
    expect(loadOnPage(sent)).toStrictEqual({
      history: null,
      unavailable: true,
    });
  });

  it("is not found for an unknown effort or sport", async () => {
    await expect(loadOnServer({}, 400)).rejects.toMatchObject({ status: 404 });
    await expect(loadOnServer({}, 200, "swim")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("goes to an effort that has a history", async () => {
    const other = { ...history, type: "10k", efforts: [] };
    await expect(loadOnServer(other)).rejects.toMatchObject({
      status: 307,
      location: "/best-efforts/run/5k",
    });
  });
});
