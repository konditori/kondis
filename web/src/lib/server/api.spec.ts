import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ eventsUrl: undefined as string | undefined }));
vi.mock("$app/env/private", () => ({ KONDIS_API_URL: undefined }));
vi.mock("$app/env/public", () => ({
  get PUBLIC_KONDIS_EVENTS_URL() {
    return env.eventsUrl;
  },
}));

import { load as layoutLoad } from "../../routes/+layout.server";
import { load as homeLoad } from "../../routes/+page.server";
import { activityEventsUrl } from "./api";

type Options = {
  forwardedProto?: string;
  cfVisitor?: string;
  demoMode?: boolean;
  apiBound?: boolean;
};

const eventsUrl = (page: string, options: Options = {}) =>
  activityEventsUrl(
    new URL(page),
    options.forwardedProto,
    options.cfVisitor,
    options.demoMode,
    options.apiBound,
  );

beforeEach(() => {
  env.eventsUrl = undefined;
});

describe("activityEventsUrl with the API as a service binding", () => {
  const bound = { apiBound: true };

  it.each([
    ["http://127.0.0.1:8787/", "ws://127.0.0.1:8787/events"],
    ["http://kondis.lan:2293/activity/1?a=b", "ws://kondis.lan:2293/events"],
    ["http://kondis.lan/", "ws://kondis.lan/events"],
    ["http://[::1]:8080/", "ws://[::1]:8080/events"],
  ])("keeps the port of %s", (page, expected) => {
    expect(eventsUrl(page, bound)).toBe(expected);
  });

  it("keeps the page's port for a configured URL on the same host", () => {
    env.eventsUrl = "ws://kondis.lan:2293/api/v1/events";
    expect(eventsUrl("http://kondis.lan:8080/", bound)).toBe(
      "ws://kondis.lan:8080/api/v1/events",
    );
    expect(eventsUrl("http://kondis.lan/", bound)).toBe(
      "ws://kondis.lan/api/v1/events",
    );
  });

  it("leaves a configured URL on another host alone", () => {
    env.eventsUrl = "ws://events.lan:9000/events";
    expect(eventsUrl("http://kondis.lan:8080/", bound)).toBe(
      "ws://events.lan:9000/events",
    );
  });

  it("still asks for a GET ticket in demo mode", () => {
    expect(
      eventsUrl("http://kondis.lan:8080/", { ...bound, demoMode: true }),
    ).toBe("ws://kondis.lan:8080/events?ticket_method=get");
  });
});

describe("activityEventsUrl with the API on its own port", () => {
  it.each(["http://kondis.lan:3000/", "http://kondis.lan/"])(
    "uses port 2293 for %s",
    (page) => {
      expect(eventsUrl(page)).toBe("ws://kondis.lan:2293/events");
      env.eventsUrl = "ws://kondis.lan:9000/api/v1/events";
      expect(eventsUrl(page)).toBe("ws://kondis.lan:2293/api/v1/events");
    },
  );
});

describe.each([true, false])(
  "activityEventsUrl over HTTPS, service binding: %s",
  (apiBound) => {
    it("keeps the port of the page", () => {
      expect(eventsUrl("https://kondis.example:8443/", { apiBound })).toBe(
        "wss://kondis.example:8443/events",
      );
      expect(
        eventsUrl("http://kondis.example/", {
          apiBound,
          forwardedProto: "https",
        }),
      ).toBe("wss://kondis.example/events");
      expect(
        eventsUrl("http://kondis.example/", {
          apiBound,
          cfVisitor: '{"scheme":"https"}',
        }),
      ).toBe("wss://kondis.example/events");
    });

    it("uses the default port for a configured URL on the same host", () => {
      env.eventsUrl = "ws://kondis.example:2293/events";
      expect(eventsUrl("https://kondis.example/", { apiBound })).toBe(
        "wss://kondis.example/events",
      );
    });
  },
);

describe("pages", () => {
  const loadEventsUrl = async (
    load: typeof layoutLoad | typeof homeLoad,
    platform?: unknown,
  ) => {
    const url = new URL("http://kondis.lan:8080/");
    const kondisFetch = (input: RequestInfo | URL) =>
      Promise.resolve(
        Response.json(String(input).endsWith("/auth/me") ? { id: "1" } : []),
      );
    const data = await (load as (event: unknown) => Promise<unknown>)({
      url,
      platform,
      request: new Request(url),
      cookies: { get: () => undefined },
      depends: vi.fn(),
      locals: { kondisFetch },
      setHeaders: vi.fn(),
      untrack: (read: () => unknown) => read(),
    });
    return (data as { eventsUrl: string }).eventsUrl;
  };

  it.each([
    ["layout", layoutLoad],
    ["home", homeLoad],
  ] as const)("the %s load follows the service binding", async (_, load) => {
    const platform = { env: { KONDIS_API: { fetch: vi.fn() } } };
    expect(await loadEventsUrl(load, platform)).toBe(
      "ws://kondis.lan:8080/events",
    );
    expect(await loadEventsUrl(load)).toBe("ws://kondis.lan:2293/events");
  });
});
