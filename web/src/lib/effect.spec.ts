import { afterEach, expect, it, vi } from "vitest";
import { fetchResponse, runRequest } from "#lib/effect.ts";

afterEach(() => vi.unstubAllGlobals());

it("sends a request that can be cancelled where AbortSignal.any is missing", async () => {
  vi.stubGlobal(
    "AbortSignal",
    Object.assign(Object.create(AbortSignal), { any: undefined }),
  );
  const { signal } = new AbortController();
  const response = await runRequest(
    fetchResponse(async () => new Response("ok"), "/api/v1/videos", { signal }),
  );
  expect(await response.text()).toBe("ok");
});
