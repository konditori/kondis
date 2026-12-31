import { describe, expect, it, vi } from "vitest";

import { load as layoutLoad } from "./+layout.server";
import { load as serverLoad } from "./+page.server";
import { load as usersLoad } from "./users/+page.server";

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

describe("admin panel", () => {
  it("sends people who aren't admins back home", async () => {
    for (const user of [undefined, { role: "user" }]) {
      await expect(
        layoutLoad({ parent: () => Promise.resolve({ user }) } as never),
      ).rejects.toMatchObject({ status: 303, location: "/" });
    }
    await expect(
      layoutLoad({
        parent: () => Promise.resolve({ user: { role: "admin" } }),
      } as never),
    ).resolves.toEqual({});
  });

  it("waits for the admin check before asking the API for anything", async () => {
    const kondisFetch = vi.fn();
    const parent = () => Promise.reject(new Error("not an admin"));
    await expect(
      usersLoad({ locals: { kondisFetch }, parent } as never),
    ).rejects.toThrow("not an admin");
    await expect(
      serverLoad({ locals: { kondisFetch }, parent } as never),
    ).rejects.toThrow("not an admin");
    expect(kondisFetch).not.toHaveBeenCalled();
  });

  it("reports whether sign-ups are open", async () => {
    const parent = () => Promise.resolve({});
    for (const [body, expected] of [
      [{ setupRequired: false, registrationEnabled: true }, true],
      [{ setupRequired: false, registrationEnabled: false }, false],
      [{ setupRequired: false }, null],
    ] as const) {
      const kondisFetch = vi.fn(() => json(body));
      await expect(
        serverLoad({ locals: { kondisFetch }, parent } as never),
      ).resolves.toEqual({ registrationEnabled: expected });
    }
  });

  it("lists accounts with the fields the page shows", async () => {
    const kondisFetch = vi.fn((_input: URL | string) =>
      json([
        {
          id: "u1",
          email: "ada@example.com",
          first_name: "Ada",
          last_name: "Lovelace",
          role: "admin",
          avatarUrl: "/api/v1/users/u1/avatar?v=1",
          unit_system: "metric",
          created_at: "2026-01-02T03:04:05.000Z",
        },
        {
          id: "u2",
          email: "bo@example.com",
          first_name: "Bo",
          last_name: "Ek",
          role: "user",
          avatarUrl: null,
          created_at: "2026-02-03T04:05:06.000Z",
        },
      ]),
    );
    const result = await usersLoad({
      locals: { kondisFetch },
      parent: () => Promise.resolve({}),
    } as never);

    expect(String(kondisFetch.mock.calls[0]?.[0])).toMatch(/api\/v1\/users$/);
    expect(result).toEqual({
      users: [
        {
          id: "u1",
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          role: "admin",
          avatarUrl: "/api/v1/users/u1/avatar?v=1",
          createdAt: "2026-01-02T03:04:05.000Z",
        },
        {
          id: "u2",
          email: "bo@example.com",
          firstName: "Bo",
          lastName: "Ek",
          role: "user",
          avatarUrl: null,
          createdAt: "2026-02-03T04:05:06.000Z",
        },
      ],
    });
  });

  it("shows an error instead of the list when the API refuses", async () => {
    const kondisFetch = vi.fn(() => json({ message: "nope" }, 500));
    await expect(
      usersLoad({
        locals: { kondisFetch },
        parent: () => Promise.resolve({}),
      } as never),
    ).resolves.toEqual({ users: null });
  });
});
