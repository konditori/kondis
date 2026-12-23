import { expect, it, vi } from "vitest";
import swedish from "../../../i18n/sv.json";
import { init } from "../hooks.client.ts";
import { catalogUrl, preferredLocale, t } from "./i18n.ts";

vi.mock("$app/env", () => ({ browser: true }));
const fetched = vi.hoisted(() => {
  // A browser showing a Swedish page.
  vi.stubEnv("SSR", false);
  vi.stubGlobal("document", { documentElement: { lang: "sv" } });
  const fetched = vi.fn<(url: string) => Promise<Response>>();
  vi.stubGlobal("fetch", fetched);
  return fetched;
});

it("does not start the app without its catalog", async () => {
  fetched.mockResolvedValueOnce(new Response("", { status: 503 }));

  await expect(init()).rejects.toThrow("503");
});

it("loads only the catalog of the page's language", async () => {
  fetched.mockReset().mockResolvedValueOnce(Response.json(swedish));

  await init();

  expect(catalogUrl()).toMatch(/sv.*\.json/);
  expect(fetched.mock.calls).toEqual([[catalogUrl()]]);
  expect(t("today")).toBe(swedish.today);
});

it("keeps its language when the browser translates the page", async () => {
  fetched.mockReset().mockResolvedValueOnce(Response.json(swedish));
  await init();

  document.documentElement.lang = "no";

  expect(t("today")).toBe(swedish.today);
  expect(preferredLocale()).toBe("sv");
});

it("asks again when the network drops the first request", async () => {
  fetched
    .mockReset()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(Response.json(swedish));

  await expect(init()).resolves.toBeUndefined();
});
