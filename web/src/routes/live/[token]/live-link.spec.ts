import { describe, expect, it, vi } from "vitest";

import { load } from "./+page.server";

const loadPage = (response: Response) => {
  const kondisFetch = vi.fn((_input: URL | string) =>
    Promise.resolve(response),
  );
  // In production only kondisFetch reaches the API.
  const fetch = vi.fn(() => Promise.reject(new Error("fetch failed")));
  const data = load({
    params: { token: "shared-token" },
    locals: { kondisFetch },
    fetch,
  } as never);
  return { data, kondisFetch };
};

describe("shared live tracking link", () => {
  it("loads the activity through the API binding", async () => {
    const { data, kondisFetch } = loadPage(Response.json({ id: "live-1" }));

    await expect(data).resolves.toEqual({
      activity: { id: "live-1" },
      token: "shared-token",
    });
    expect(String(kondisFetch.mock.calls[0]?.[0])).toMatch(
      /api\/v1\/live-activities\/shared\/shared-token$/,
    );
  });

  it("answers with the status of the API when the link is unavailable", async () => {
    const { data } = loadPage(new Response(null, { status: 404 }));

    await expect(data).rejects.toMatchObject({ status: 404 });
  });
});
