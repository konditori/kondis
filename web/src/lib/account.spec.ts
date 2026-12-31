import { describe, expect, it, vi } from "vitest";

import { checkAccount, isPublicPage, loginAddress } from "./account";

const ada = { id: "u1", firstName: "Ada", role: "user" };
const answer = (body: unknown, status = 200) =>
  vi.fn(() => Promise.resolve(Response.json(body, { status })));

describe("isPublicPage", () => {
  it.each(["/login", "/register", "/setup", "/setup/account", "/live/token"])(
    "shows no account on %s",
    (path) => expect(isPublicPage(path)).toBe(true),
  );

  it.each(["/", "/you", "/settings", "/train/live/id", "/logins", "/live"])(
    "shows the account on %s",
    (path) => expect(isPublicPage(path)).toBe(false),
  );
});

describe("loginAddress", () => {
  it.each([
    ["/you", "/login"],
    ["/?search=run", "/login"],
    [
      "/settings/connections/authorize?state=1",
      "/login?returnTo=%2Fsettings%2Fconnections%2Fauthorize%3Fstate%3D1",
    ],
  ])("signs in on the way to %s at %s", (path, login) =>
    expect(loginAddress(new URL(path, "https://fitness.example"))).toBe(login),
  );
});

describe("checkAccount", () => {
  it("asks the server and not a cache", async () => {
    const request = answer(ada);
    await expect(checkAccount(ada, request)).resolves.toBe("same");
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/auth/me",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("notices a session that ended", async () => {
    await expect(checkAccount(ada, answer({}, 401))).resolves.toBe("ended");
  });

  it("notices another account in the same browser", async () => {
    const bo = { ...ada, id: "u2" };
    await expect(checkAccount(ada, answer(bo))).resolves.toBe("other");
  });

  it("notices a new role", async () => {
    const admin = { ...ada, role: "admin" };
    await expect(checkAccount(ada, answer(admin))).resolves.toBe("changed");
  });

  it("keeps the page when the server cannot say", async () => {
    await expect(checkAccount(ada, answer({}, 502))).resolves.toBe("same");
    const offline = () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(checkAccount(ada, offline)).resolves.toBe("same");
  });
});
