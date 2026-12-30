import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preloadActivityPage } from "#lib/activity-page-code.ts";

const { preloadCode } = vi.hoisted(() => ({
  preloadCode: vi.fn(() => Promise.resolve()),
}));
vi.mock("$app/navigation", () => ({ preloadCode }));

const image = (complete: boolean, top = 0) => ({
  complete,
  getBoundingClientRect: () => ({ top, bottom: top + 200 }),
});
const page = { readyState: "complete", images: [] as unknown[] };
let loaded: number;

beforeEach(() => {
  vi.useFakeTimers();
  page.readyState = "complete";
  page.images = [];
  loaded = 40;
  vi.stubGlobal("document", page);
  vi.stubGlobal("performance", {
    getEntriesByType: () => Array.from({ length: loaded }),
  });
  vi.stubGlobal("window", { innerHeight: 800 });
  vi.stubGlobal("navigator", {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  preloadCode.mockClear();
});

it("gets the scripts of the activity page once, a moment after the page is there", () => {
  preloadActivityPage();
  expect(preloadCode).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(preloadCode.mock.calls).toEqual([["/activities/[id]"]]);
});

it("waits for the page, its photos, the scripts of the map, and then its tiles", () => {
  page.readyState = "interactive";
  preloadActivityPage();
  vi.advanceTimersByTime(5000);
  page.readyState = "complete";
  page.images = [image(true), image(false, 900)];
  vi.advanceTimersByTime(5000);
  page.images = [image(true), image(true, 900)];
  while (loaded < 50) {
    loaded++;
    vi.advanceTimersByTime(500);
  }
  page.images = [image(true), image(true, 900), image(false)];
  vi.advanceTimersByTime(5000);
  expect(preloadCode).not.toHaveBeenCalled();
  page.images = [image(true)];
  vi.advanceTimersByTime(1000);
  expect(preloadCode).toHaveBeenCalledOnce();
});

it("does not wait for lazy images that nobody has scrolled to", () => {
  page.images = [image(true), image(false, 5000), image(false, -5000)];
  preloadActivityPage();
  vi.advanceTimersByTime(1000);
  expect(preloadCode).toHaveBeenCalledOnce();
});

it("gets nothing when the browser saves data, or once nobody is signed in any more", () => {
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  preloadActivityPage();
  vi.stubGlobal("navigator", { connection: { saveData: false } });
  preloadActivityPage()();
  vi.advanceTimersByTime(60_000);
  expect(preloadCode).not.toHaveBeenCalled();
});

it("leaves a failure to the click on an activity", async () => {
  preloadCode.mockImplementationOnce(() => Promise.reject(new Error("gone")));
  preloadActivityPage();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(preloadCode).toHaveBeenCalledOnce();
});
