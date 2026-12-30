import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as logout } from "../logout/+server";
import { actions, load as loadSetup } from "./+page.server";
import { actions as accountActions, load } from "./account/+page.server";

describe.each([
  ["http://192.168.1.20:2293", false],
  ["https://kondis.example", true],
])("cookies at %s", (origin, secure) => {
  const cookies = {
    get: vi.fn<() => string | undefined>(() => "ticket"),
    set: vi.fn(),
    delete: vi.fn(),
  };
  const event = (path: string, ...responses: Response[]) => {
    const url = new URL(path, origin);
    const fetch = vi.fn(() => Promise.resolve(responses.shift()!));
    return {
      url,
      cookies,
      request: new Request(url, { method: "POST", body: new FormData() }),
      fetch,
      locals: { kondisFetch: fetch, locale: "en" },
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

  it("forgets a setup ticket whose cookie expired before the form was sent", async () => {
    cookies.get.mockReturnValueOnce(undefined);
    await expect(
      accountActions.setup(
        event("/setup/account", new Response(null, { status: 400 })),
      ),
    ).resolves.toMatchObject({ status: 400 });
    expectDeleted("kondis_setup_ticket");
  });

  it.each([
    [400, "Check the email, and use a first name"],
    [429, "Something went wrong"],
    [503, "Something went wrong"],
  ])(
    "keeps the setup ticket and the form when the server answers %i",
    async (status, error) => {
      const form = new FormData();
      form.set("email", "admin@homelab");
      form.set("firstName", "Ada");
      const sent = event("/setup/account", new Response(null, { status }));
      Object.assign(sent, {
        request: new Request(new URL("/setup/account", origin), {
          method: "POST",
          body: form,
        }),
      });

      await expect(accountActions.setup(sent)).resolves.toMatchObject({
        status: 400,
        data: {
          email: "admin@homelab",
          firstName: "Ada",
          error: expect.stringContaining(error),
        },
      });
      expect(cookies.delete).not.toHaveBeenCalled();
    },
  );

  it("forgets a setup ticket that expired before the page was opened", async () => {
    await expect(
      load(
        event(
          "/setup/account",
          Response.json({ setupRequired: true }),
          new Response(null, { status: 401 }),
        ),
      ),
    ).rejects.toMatchObject({ location: "/setup?expired" });
    expectDeleted("kondis_setup_ticket");
  });

  // Also after a failed submit, which has deleted the ticket.
  it("says on the token page why the account page sent the admin back", async () => {
    const answer = () => Response.json({ setupRequired: true });
    cookies.get.mockReturnValueOnce(undefined);
    await expect(load(event("/setup/account", answer()))).rejects.toMatchObject(
      { location: "/setup?expired" },
    );

    await expect(loadSetup(event("/setup?expired", answer()))).resolves.toEqual(
      { expired: true },
    );
    await expect(loadSetup(event("/setup", answer()))).resolves.toEqual({
      expired: false,
    });
  });

  it("keeps the setup ticket and the page while the server fails", async () => {
    const failed = () => new Response(null, { status: 503 });
    await expect(
      load(event("/setup/account", failed(), failed())),
    ).resolves.toEqual({});
    expect(cookies.delete).not.toHaveBeenCalled();
  });

  it("forgets the session on logout", async () => {
    await expect(
      logout(event("/logout", new Response())),
    ).rejects.toMatchObject({ status: 303, location: "/login" });
    expectDeleted("kondis_session");
  });
});
