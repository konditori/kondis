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
  it("answers with the status of the API when the link is unavailable", async () => {
    const { data } = loadPage(new Response(null, { status: 404 }));

    await expect(data).rejects.toMatchObject({ status: 404 });
  });
});
