import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ browser: false }));
vi.mock("$app/env", () => ({
  get browser() {
    return app.browser;
  },
}));

import { load as notifications } from "../routes/notifications/+page";
import { load as people } from "../routes/people/+page";
import { load as person } from "../routes/people/[id]/+page";
import { load as you } from "../routes/you/+page";
import {
  browserTimeZone,
  FIRST_ANSWERS_MS,
  firstAnswers,
  parseTimeZone,
  rememberTimeZone,
} from "./first-answers";

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));
const never = () => new Promise<Response>(() => {});

function event(
  answer: (path: string) => Promise<Response>,
  parent: object = { user: { id: "me" }, timeZone: "Asia/Tokyo" },
) {
  const asked: { path: string; method: string }[] = [];
  return {
    asked,
    setHeaders: vi.fn(),
    params: { id: "a/b" },
    parent: vi.fn(() => Promise.resolve(parent)),
    fetch: vi.fn((path: string, init?: RequestInit) => {
      if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
      asked.push({ path, method: init?.method ?? "GET" });
      return answer(path);
    }),
  };
}

const loads = { notifications, people, person, you };
const run = (load: unknown, input: object) =>
  (load as (input: object) => Promise<{ first: unknown }>)(input);

beforeEach(() => {
  app.browser = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("firstAnswers on the server", () => {
  it("gives what is there when an answer fails, breaks off or is late", async () => {
    vi.useFakeTimers();
    const slowBody = Response.json({});
    vi.spyOn(slowBody, "json").mockImplementation(() => new Promise(() => {}));
    const answers = firstAnswers(
      event((path) => {
        if (path.endsWith("ok")) return json({ ok: true });
        if (path.endsWith("gone")) return json({}, 404);
        if (path.endsWith("down")) return Promise.reject(new Error("down"));
        if (path.endsWith("html"))
          return Promise.resolve(new Response("<p>Bad gateway</p>"));
        return path.endsWith("body") ? Promise.resolve(slowBody) : never();
      }) as never,
      ["ok", "gone", "down", "html", "body", "late"],
    );
    let done = false;
    void answers.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(FIRST_ANSWERS_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(await answers).toEqual([{ ok: true }, null, null, null, null, null]);
  });

  it("does not wait longer than the answers take", async () => {
    vi.useFakeTimers();
    await expect(
      firstAnswers(event(() => json([])) as never, ["people"]),
    ).resolves.toEqual([[]]);
  });
});

describe("the loads of the pages", () => {
  it.each(Object.entries(loads))(
    "%s reads its answers for a new document",
    async (name, load) => {
      const input = event((path) => json({ path }));
      const { first } = await run(load, input);
      expect(first).not.toBeNull();
      // Marking notifications as read is a POST.
      expect(new Set(input.asked.map(({ method }) => method))).toEqual(
        new Set(["GET"]),
      );
      expect(input.asked).toHaveLength(name in { you, person } ? 4 : 1);
      // Personal, and old when it comes from a cache.
      expect(input.setHeaders).toHaveBeenCalledWith({
        "x-kondis-cache-bypass": "1",
      });
    },
  );

  it.each(Object.entries(loads))(
    "%s asks for nothing without an account",
    async (_, load) => {
      const input = event(() => json([]), { user: undefined, timeZone: null });
      expect(await run(load, input)).toEqual({ first: null });
      expect(input.asked).toEqual([]);
    },
  );

  it.each(Object.entries(loads))(
    "%s asks for nothing in the browser, and waits for nothing in the app",
    async (_, load) => {
      app.browser = true;
      const dataset: Record<string, string> = {};
      vi.stubGlobal("document", { documentElement: { dataset } });
      // While the page hydrates, an answer that did not come with it stays away.
      const hydrating = event(never);
      const { first } = await run(load, hydrating);
      expect(first).toBeNull();
      expect(hydrating.asked).toEqual([]);

      dataset.hydrated = "";
      const input = event(never);
      expect(await run(load, input)).toEqual({ first: null });
      expect(input.fetch).not.toHaveBeenCalled();
      expect(input.parent).not.toHaveBeenCalled();
    },
  );

  it("leaves the month totals to the browser without its time zone", async () => {
    const input = event((path) => json({ path }), {
      user: { id: "me" },
      timeZone: null,
    });
    expect(await run(you, input)).toMatchObject({
      first: { id: "me", timeZone: null, totals: null },
    });
    expect(input.asked.map(({ path }) => path)).toEqual([
      "/api/v1/people/me",
      "/api/v1/people/me/activities?limit=50&track=none",
      "/api/v1/people/me/records",
    ]);
  });

  it("leaves a person it cannot read to the browser", async () => {
    const input = event((path) =>
      path.endsWith("/a%2Fb") ? json({}, 404) : json({}),
    );
    expect(await run(person, input)).toEqual({ first: null });
  });
});

describe("the time zone cookie", () => {
  it.each(["Europe/Stockholm", "Asia/Kathmandu", "UTC"])("reads %s", (zone) => {
    expect(parseTimeZone(zone)).toBe(zone);
  });

  it.each([undefined, "", "Mars/Olympus", "Europe/Stockholm; x=1", "../you"])(
    "ignores %s",
    (value) => {
      expect(parseTimeZone(value)).toBeNull();
    },
  );

  it("is written only when the server does not know the zone", () => {
    const document = { cookie: "" };
    vi.stubGlobal("document", document);
    rememberTimeZone(browserTimeZone());
    expect(document.cookie).toBe("");
    rememberTimeZone(null);
    expect(document.cookie).toMatch(
      `kondis_time_zone=${encodeURIComponent(browserTimeZone())}; path=/;`,
    );
  });
});
