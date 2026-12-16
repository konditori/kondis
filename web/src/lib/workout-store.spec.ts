import { expect, it, vi } from "vitest";
import { Type5 } from "@kondis/sdk/effect";
import { readStrengthOps } from "#lib/strength-ops.ts";
import {
  WorkoutStore,
  type Op,
  type WorkoutDoc,
} from "#lib/workout-store.svelte.ts";

vi.mock("#lib/strength-ops.ts", () => ({
  readStrengthOps: vi.fn(),
  persistStrengthOps: vi.fn().mockResolvedValue(undefined),
}));

it("sends restored edits before edits made while the offline queue is loading", async () => {
  vi.useFakeTimers();
  const older: Op = {
    opId: "10000000-0000-4000-8000-000000000001",
    at: "2026-12-01T10:00:00.000Z",
    type: Type5.WorkoutUpdate,
    name: "Offline name",
  };
  vi.setSystemTime(new Date("2026-12-01T10:01:00Z"));
  const disk = Promise.withResolvers<Op[]>();
  vi.mocked(readStrengthOps).mockReturnValue(disk.promise);
  const doc = {
    workout: { id: "workout", revision: 1, status: "active", name: "Original" },
  } as WorkoutDoc;
  const sent: Op[] = [];
  const server = structuredClone(doc);
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const { ops } = JSON.parse(String(init.body)) as { ops: Op[] };
      sent.push(...ops);
      for (const op of ops) {
        if (op.type === Type5.WorkoutUpdate && op.name !== undefined) {
          server.workout.name = op.name;
        }
      }
      return Response.json({
        revision: ++server.workout.revision,
        applied: ops.map(({ opId }) => opId),
      });
    }
    return Response.json(server);
  });
  const store = new WorkoutStore(structuredClone(doc));
  try {
    const restored = store.restore();
    store.rename("New name");
    await vi.advanceTimersByTimeAsync(400);
    disk.resolve([older]);
    await restored;
    await store.settle();

    expect(
      sent.map((op) => op.type === Type5.WorkoutUpdate && op.name),
    ).toEqual(["Offline name", "New name"]);
    expect(store.workout.name).toBe("New name");
  } finally {
    store.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
