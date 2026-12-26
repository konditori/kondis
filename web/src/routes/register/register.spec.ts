import { expect, it, vi } from "vitest";

import { actions } from "./+page.server";

it.each([
  [400, "en", "Check the email"],
  [409, "en", "already has an account"],
  [409, "sv", "Det finns redan ett konto"],
  [429, "en", "Too many attempts."],
  [503, "en", "Something went wrong."],
])(
  "says why no account was made when the server answers %i in %s",
  async (status, locale, why) => {
    const form = new FormData();
    form.set("email", "ada@example.com");
    await expect(
      actions.register({
        request: new Request("https://fitness.example/register?/register", {
          method: "POST",
          body: form,
        }),
        fetch: vi.fn(() => Promise.resolve(new Response(null, { status }))),
        locals: { locale },
        url: new URL("https://fitness.example/register?/register"),
      } as never),
    ).resolves.toMatchObject({
      data: { email: "ada@example.com", error: expect.stringContaining(why) },
    });
  },
);
