import { afterEach, expect, it, vi } from "vitest";
import { gymsOf, saveGyms } from "#lib/gyms.svelte.ts";
import { newGym, type Gym } from "#lib/strength.ts";
import { WorkoutStore, type WorkoutDoc } from "#lib/workout-store.svelte.ts";

vi.mock("#lib/strength-ops.ts", () => ({
  readStrengthOps: vi.fn().mockResolvedValue([]),
  persistStrengthOps: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => vi.unstubAllGlobals());

const home = newGym("kg", "home", "Home");
const work = newGym("kg", "work", "Work");
const beach = newGym("kg", "beach", "Beach");

/** A workout whose saves are answered by hand, in the order they were sent. */
function start() {
  const requests: { gyms: Gym[]; answer: (response: Response) => void }[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    const { gyms } = JSON.parse(String(init.body)) as { gyms: Gym[] };
    requests.push({ gyms, answer: resolve });
    return promise;
  });
  const store = new WorkoutStore({
    workout: { id: "workout", status: "active" },
    context: { preferences: { gyms: [home] } },
  } as unknown as WorkoutDoc);
  const names = () => gymsOf(store).map(({ id }) => id);
  const succeed = (at: number) =>
    requests[at].answer(Response.json({ gyms: requests[at].gyms }));
  return { store, requests, names, succeed };
}

it("keeps a gym edit made while an earlier one is being saved", async () => {
  const { store, requests, names, succeed } = start();
  const first = saveGyms(store, [home, work]);
  const second = saveGyms(store, [home, work, beach]);
  await vi.waitFor(() => expect(requests).toHaveLength(1));

  succeed(0);
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(names()).toEqual(["home", "work", "beach"]);
  succeed(1);

  expect(await Promise.all([first, second])).toEqual([null, null]);
  expect(requests[1].gyms.map(({ id }) => id)).toEqual([
    "home",
    "work",
    "beach",
  ]);
  expect(names()).toEqual(["home", "work", "beach"]);
});

it("goes back to the gyms the server has when the last save fails", async () => {
  const { store, requests, names, succeed } = start();
  const saves = [
    saveGyms(store, [home, work]),
    saveGyms(store, [home, work, beach]),
  ];
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  succeed(0);
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  requests[1].answer(new Response(null, { status: 400 }));

  expect((await Promise.all(saves))[1]).toBeTruthy();
  expect(names()).toEqual(["home", "work"]);
});
