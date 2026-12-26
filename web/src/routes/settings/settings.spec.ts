import { describe, expect, it, vi } from "vitest";

import { UNIT_SYSTEM_COOKIE } from "#lib/units.ts";
import { load } from "../+layout.server";
import { actions } from "./+page.server";

describe("unit preference settings", () => {
  it("defaults to metric and reads a valid preference during SSR", async () => {
    const cookies: Record<string, string> = {};
    const get = (name: string) => cookies[name];
    const kondisFetch = vi.fn(() =>
      Promise.resolve(
        new Response("[]", { headers: { "content-type": "application/json" } }),
      ),
    );
    const event = () => ({
      cookies: { get },
      depends: vi.fn(),
      locals: { kondisFetch },
    });

    expect(await load(event() as never)).toEqual({
      locale: "en",
      user: undefined,
      authenticated: true,
      unitSystem: "metric",
      timeZone: null,
      activityTypes: [],
    });
    cookies[UNIT_SYSTEM_COOKIE] = "imperial";
    expect(await load(event() as never)).toEqual({
      locale: "en",
      user: undefined,
      authenticated: true,
      unitSystem: "imperial",
      timeZone: null,
      activityTypes: [],
    });
  });

  it("prefers the account's units over the cookie", async () => {
    const get = vi.fn().mockReturnValue("metric");
    const kondisFetch = vi.fn((input: URL | string) =>
      Promise.resolve(
        new Response(
          String(input).endsWith("auth/me")
            ? JSON.stringify({ id: "u1", unitSystem: "imperial" })
            : "[]",
          { headers: { "content-type": "application/json" } },
        ),
      ),
    );

    await expect(
      load({
        cookies: { get },
        depends: vi.fn(),
        locals: { kondisFetch },
        request: new Request("http://localhost/"),
        untrack: (read: () => unknown) => read(),
        url: new URL("http://localhost/"),
      } as never),
    ).resolves.toMatchObject({ unitSystem: "imperial" });
  });

  it("saves a valid preference to the account and an SSR-readable cookie", async () => {
    const formData = new FormData();
    formData.set("unitSystem", "imperial");
    const set = vi.fn();
    const kondisFetch = vi.fn((_input: URL, _init: RequestInit) =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );

    await expect(
      actions.default({
        cookies: { set },
        locals: { kondisFetch },
        request: new Request("http://localhost/settings", {
          method: "POST",
          body: formData,
        }),
        url: new URL("http://localhost/settings"),
      } as never),
    ).resolves.toEqual({ saved: true });

    expect(String(kondisFetch.mock.calls[0]?.[0])).toMatch(
      /\/api\/v1\/users\/me$/,
    );
    expect(kondisFetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ unitSystem: "imperial" }),
      }),
    );
    expect(set).toHaveBeenCalledWith(
      UNIT_SYSTEM_COOKIE,
      "imperial",
      expect.objectContaining({ httpOnly: true, path: "/", sameSite: "lax" }),
    );
  });

  it("rejects unsupported preferences", async () => {
    const formData = new FormData();
    formData.set("unitSystem", "nautical");

    await expect(
      actions.default({
        cookies: { set: vi.fn() },
        locals: { kondisFetch: vi.fn() },
        request: new Request("http://localhost/settings", {
          method: "POST",
          body: formData,
        }),
        url: new URL("http://localhost/settings"),
      } as never),
    ).resolves.toMatchObject({ status: 400 });
  });
});
