import { describe, expect, it, vi } from "vitest";

import { load } from "./+layout.server";

const user = { id: "u1", role: "user", unitSystem: "metric" };

/** Runs the load and reports whether SvelteKit would run it again for the next address, as it does for one it read. */
async function run(
  path: string,
  answers: {
    me?: Response | Promise<Response>;
    types?: Response | Promise<Response>;
  } = {},
) {
  let tracking = true;
  let readsAddress = false;
  const url = new Proxy(new URL(path, "https://fitness.example"), {
    get(target, key) {
      if (tracking) readsAddress = true;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const result = (await load({
    cookies: { get: () => undefined },
    depends: () => {},
    locals: {
      kondisFetch: (input: URL | string) => {
        const { pathname } = new URL(String(input));
        if (pathname.endsWith("/auth/me"))
          return Promise.resolve(answers.me ?? Response.json(user));
        if (pathname.endsWith("/auth/setup"))
          return Promise.resolve(Response.json({ setupRequired: false }));
        return Promise.resolve(answers.types ?? Response.json([]));
      },
    },
    request: new Request("https://fitness.example/"),
    untrack: <T>(read: () => T) => {
      tracking = false;
      try {
        return read();
      } finally {
        tracking = true;
      }
    },
    url,
  } as never)) as { user?: unknown; authenticated: boolean };
  return { result, readsAddress };
}

describe("root layout", () => {
  it.each(["/", "/you", "/admin/users", "/activities/a1"])(
    "keeps the account of %s for the next page",
    async (path) => {
      const { result, readsAddress } = await run(path);
      expect(result).toMatchObject({ user, authenticated: true });
      expect(readsAddress).toBe(false);
    },
  );

  it.each(["/login", "/register", "/setup", "/setup/account", "/live/token"])(
    "loads the account for the page after %s",
    async (path) => {
      const { result, readsAddress } = await run(path);
      expect(result.user).toBeUndefined();
      expect(result.authenticated).toBe(false);
      expect(readsAddress).toBe(true);
    },
  );

  it("asks again for activity types that failed to load", async () => {
    const types = Response.json({}, { status: 503 });
    expect((await run("/you", { types })).readsAddress).toBe(true);
  });

  it("survives an API that drops the activity types before it answers about the account", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { result } = await run("/you", {
        // Longer than Node waits before it stops a server for a rejection that nothing handles.
        me: new Promise((resolve) =>
          setTimeout(() => resolve(Response.json(user)), 20),
        ),
        types: Promise.reject(new TypeError("fetch failed")),
      });
      expect(result).toMatchObject({ user, activityTypes: [] });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("sends an ended session to the login page", async () => {
    const me = () => Response.json({}, { status: 401 });
    await expect(run("/you", { me: me() })).rejects.toMatchObject({
      status: 303,
      location: "/login",
    });
    await expect(
      run("/settings/connections/authorize?state=1", { me: me() }),
    ).rejects.toMatchObject({
      location: `/login?returnTo=${encodeURIComponent("/settings/connections/authorize?state=1")}`,
    });
  });
});
