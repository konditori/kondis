import { describe, expect, it, vi } from "vitest";

import { checkAccount, isPublicPage } from "./account";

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
    await expect(checkAccount(ada, answer({}, 401))).resolves.toBe("gone");
  });

  it("notices another account in the same browser", async () => {
    const bo = { ...ada, id: "u2" };
    await expect(checkAccount(ada, answer(bo))).resolves.toBe("gone");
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
