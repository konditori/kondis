import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ browser: false }));
vi.mock("$app/env", () => ({
  get browser() {
    return app.browser;
  },
}));

import { handle } from "../hooks.server";
import { load as notifications } from "../routes/notifications/+page";
import { load as people } from "../routes/people/+page";
import { FIRST_ANSWER_MS } from "./first-answer";

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));
const never = () => new Promise<Response>(() => {});

function event(
  answer: () => Promise<Response>,
  parent: object = { user: { id: "me" } },
) {
  return {
    setHeaders: vi.fn(),
    parent: vi.fn(() => Promise.resolve(parent)),
    fetch: vi.fn((_path: string, init?: RequestInit) =>
      init?.signal?.aborted ? Promise.reject(init.signal.reason) : answer(),
    ),
  };
}

const run = (load: unknown, input: object) =>
  (load as (input: object) => Promise<{ first: unknown }>)(input);

beforeEach(() => {
  app.browser = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([
  { load: people, path: "/api/v1/people?query=" },
  { load: notifications, path: "/api/v1/notifications?limit=50" },
])("a new document with $path", ({ load, path }) => {
  it("has the answer, which no cache may keep", async () => {
    const input = event(() => json(["answer"]));
    expect(await run(load, input)).toEqual({ first: ["answer"] });
    expect(input.fetch).toHaveBeenCalledOnce();
    expect(input.fetch.mock.calls[0]).toEqual([
      path,
      { signal: expect.any(AbortSignal) as AbortSignal },
    ]);
    expect(input.setHeaders).toHaveBeenCalledWith({
      "x-kondis-cache-bypass": "1",
    });
  });

  it.each([
    { why: "nobody is signed in", parent: { user: undefined } },
    {
      why: "the CDN keeps the page, in the demo",
      parent: { user: { id: "me" }, demo: true },
    },
  ])("asks for nothing when $why", async ({ parent }) => {
    const input = event(() => json([]), parent);
    expect(await run(load, input)).toEqual({ first: null });
    expect(input.fetch).not.toHaveBeenCalled();
    expect(input.setHeaders).not.toHaveBeenCalled();
  });

  it.each([
    { why: "an error", answer: () => json({}, 500) },
    { why: "no connection", answer: () => Promise.reject(new Error("down")) },
    {
      why: "a page of a proxy",
      answer: () => Promise.resolve(new Response("<p>Bad gateway</p>")),
    },
  ])("leaves it to the browser after $why", async ({ answer }) => {
    expect(await run(load, event(answer))).toEqual({ first: null });
  });

  it("does not wait for a late answer, or for the rest of one", async () => {
    vi.useFakeTimers();
    const half = Response.json({});
    vi.spyOn(half, "json").mockImplementation(() => new Promise(() => {}));
    for (const answer of [never, () => Promise.resolve(half)]) {
      let done: unknown;
      void run(load, event(answer)).then((data) => (done = data));
      await vi.advanceTimersByTimeAsync(FIRST_ANSWER_MS - 1);
      expect(done).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toEqual({ first: null });
    }
  });

  it("asks for nothing in the browser, and waits for nothing in the app", async () => {
    app.browser = true;
    const dataset: Record<string, string> = {};
    vi.stubGlobal("document", { documentElement: { dataset } });
    // While the page hydrates, an answer that did not come with it stays away.
    const hydrating = event(never);
    expect(await run(load, hydrating)).toEqual({ first: null });

    dataset.hydrated = "";
    const input = event(never);
    expect(await run(load, input)).toEqual({ first: null });
    expect(input.parent).not.toHaveBeenCalled();
    expect(input.fetch).not.toHaveBeenCalled();
  });
});

describe("the headers of a page with an answer", () => {
  it.each([{ demo: "true" }, { demo: undefined }])(
    "keep it out of every cache, demo: $demo",
    async ({ demo }) => {
      const headers = new Headers();
      const setHeaders = (added: Record<string, string>) => {
        for (const [name, value] of Object.entries(added))
          headers.set(name, value);
      };
      const response = await handle({
        event: {
          url: new URL("https://kondis.example/people"),
          request: new Request("https://kondis.example/people"),
          cookies: { get: () => undefined },
          locals: {},
          platform: { env: { KONDIS_DEMO_MODE: demo } },
          setHeaders,
        } as never,
        resolve: async () => {
          await run(people, { ...event(() => json([])), setHeaders });
          return new Response("<p>Anna</p>", { headers });
        },
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
      expect(response.headers.get("x-kondis-cache-bypass")).toBeNull();
    },
  );
});
