import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as logout } from "../logout/+server";
import { actions } from "./+page.server";
import { actions as accountActions, load } from "./account/+page.server";

describe.each([
  ["http://192.168.1.20:2293", false],
  ["https://kondis.example", true],
])("cookies at %s", (origin, secure) => {
  const cookies = { get: vi.fn(() => "ticket"), set: vi.fn(), delete: vi.fn() };
  const event = (path: string, ...responses: Response[]) => {
    const url = new URL(path, origin);
    const fetch = vi.fn(() => Promise.resolve(responses.shift()!));
    return {
      url,
      cookies,
      request: new Request(url, { method: "POST", body: new FormData() }),
      fetch,
      locals: { kondisFetch: fetch },
    } as never;
  };
  const expectDeleted = (name: string) =>
    expect(cookies.delete).toHaveBeenCalledExactlyOnceWith(name, {
      path: "/",
      secure,
    });

  beforeEach(() => vi.clearAllMocks());

  it("remembers the setup ticket", async () => {
    await expect(
      actions.verify(event("/setup", Response.json({ token: "ticket" }))),
    ).rejects.toMatchObject({ status: 303, location: "/setup/account" });

    expect(cookies.set).toHaveBeenCalledExactlyOnceWith(
      "kondis_setup_ticket",
      "ticket",
      expect.objectContaining({ secure }),
    );
  });

  it("signs in the new admin and forgets the setup ticket", async () => {
    await expect(
      accountActions.setup(
        event("/setup/account", Response.json({ accessToken: "session" })),
      ),
    ).rejects.toMatchObject({ status: 303, location: "/" });

    expect(cookies.set).toHaveBeenCalledExactlyOnceWith(
      "kondis_session",
      "session",
      expect.objectContaining({ secure }),
    );
    expectDeleted("kondis_setup_ticket");
  });

  it("forgets a setup ticket that expired before the form was sent", async () => {
    await expect(
      accountActions.setup(
        event("/setup/account", new Response(null, { status: 401 })),
      ),
    ).resolves.toMatchObject({ status: 400 });
    expectDeleted("kondis_setup_ticket");
  });

  it("forgets a setup ticket that expired before the page was opened", async () => {
    await expect(
      load(
        event(
          "/setup/account",
          Response.json({ setupRequired: true }),
          new Response(null, { status: 401 }),
        ),
      ),
    ).rejects.toMatchObject({ location: "/setup" });
    expectDeleted("kondis_setup_ticket");
  });

  it("forgets the session on logout", async () => {
    await expect(
      logout(event("/logout", new Response())),
    ).rejects.toMatchObject({ status: 303, location: "/login" });
    expectDeleted("kondis_session");
  });
});
