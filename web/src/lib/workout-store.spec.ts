import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { Type5 } from "@kondis/sdk/effect";
import type { StrengthWorkoutEvent } from "#lib/realtime.ts";
import { persistStrengthOps, readStrengthOps } from "#lib/strength-ops.ts";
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

it("gives the sets left at the finish their targets, like checking each one off, and can open them again", () => {
  vi.stubGlobal("fetch", () => Promise.withResolvers<Response>().promise);
  const planned = {
    kind: "working",
    completedAt: null,
    weightKg: null,
    reps: null,
    targetWeightKg: 100,
    targetReps: 5,
  };
  const store = new WorkoutStore({
    workout: {
      id: "workout",
      revision: 1,
      status: "active",
      blocks: [
        {
          id: "block",
          sets: [
            { ...planned, id: "planned" },
            { ...planned, id: "changed", weightKg: 90, reps: 8 },
            { ...planned, id: "done", completedAt: "2026-12-01T09:00:00.000Z" },
          ],
        },
      ],
    },
  } as unknown as WorkoutDoc);
  const sets = () =>
    store.workout.blocks[0].sets.map(({ id, completedAt, weightKg, reps }) => ({
      id,
      completedAt,
      weightKg,
      reps,
    }));
  try {
    const before = sets();
    const reopen = store.completeRemaining();

    expect(store.pending).toEqual([
      expect.objectContaining({
        id: "planned",
        completedAt: expect.any(String),
        weightKg: 100,
        reps: 5,
      }),
      expect.objectContaining({
        id: "changed",
        completedAt: expect.any(String),
        weightKg: 90,
        reps: 8,
      }),
    ]);

    reopen();
    expect(sets()).toEqual(before);
  } finally {
    store.dispose();
    vi.unstubAllGlobals();
  }
});

describe("following realtime events", () => {
  /** When the first edit is sent: 400 ms after it was made. */
  const SEND = 400;
  /** The server refuses a batch with this name in it. */
  const INVALID = "invalid";
  let store: WorkoutStore;
  let server: ReturnType<typeof fakeServer>;

  /**
  Commits a send or an edit from another device at once and announces it `event` ms later, like the real
  server, which does not wait for its answer to be read. A reload answers with the workout as it was when asked.
  */
  function fakeServer() {
    const workout = {
      id: "workout",
      revision: 1,
      status: "active" as StrengthWorkoutEvent["workout"]["status"],
      name: "Original",
      notes: null as string | null,
    };
    const after = <T>(ms: number, value: () => T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value()), ms));
    const fake = {
      workout,
      delays: { event: 10, answer: 50, reload: 50 },
      /** Sends that reach the server from now on; the rest fail. */
      sends: Infinity,
      failingReloads: 0,
      reloads: 0,
      commit(changes: Partial<typeof workout>) {
        Object.assign(workout, changes);
        workout.revision++;
        const event = structuredClone(workout);
        setTimeout(
          () => void store.follow(event).catch(() => {}),
          fake.delays.event,
        );
      },
      async fetch(_url: string, init?: RequestInit) {
        if (init?.method === "POST") {
          if (fake.sends-- <= 0)
            return after(fake.delays.answer, () => Response.error());
          const { ops } = JSON.parse(String(init.body)) as { ops: Op[] };
          if (ops.some((op) => "name" in op && op.name === INVALID))
            return after(fake.delays.answer, () =>
              Response.json({ statusCode: 400 }, { status: 400 }),
            );
          for (const op of ops)
            if (op.type === Type5.WorkoutUpdate) fake.commit({ name: op.name });
          const { revision } = workout;
          return after(fake.delays.answer, () =>
            Response.json({ revision, applied: ops.map(({ opId }) => opId) }),
          );
        }
        fake.reloads++;
        const failed = fake.failingReloads-- > 0;
        const doc = structuredClone({ workout });
        return after(fake.delays.reload, () =>
          failed ? Response.error() : Response.json(doc),
        );
      },
    };
    return fake;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(readStrengthOps).mockResolvedValue([]);
    server = fakeServer();
    vi.stubGlobal("fetch", server.fetch);
    store = new WorkoutStore(
      structuredClone({ workout: server.workout }) as unknown as WorkoutDoc,
    );
  });

  afterEach(() => {
    store.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["just before", 50],
    ["long before", 5000],
  ])(
    "reloads once for an own edit whose event comes %s the answer",
    async (_, answer) => {
      server.delays.answer = answer;
      store.rename("Mine");
      await vi.advanceTimersByTimeAsync(SEND + answer + 1000);

      expect(store.pending).toEqual([]);
      expect(store.workout).toMatchObject({ name: "Mine", revision: 2 });
      expect(server.reloads).toBe(1);
    },
  );

  it("shows another device's edit made while the reload after a send is running", async () => {
    store.rename("Mine");
    await vi.advanceTimersByTimeAsync(SEND + server.delays.answer + 10);
    expect(server.reloads).toBeGreaterThan(0);
    // Its event arrives before the reload's answer, which does not have the edit.
    server.commit({ notes: "Theirs" });
    await vi.advanceTimersByTimeAsync(1000);

    expect(store.workout).toMatchObject({ name: "Mine", notes: "Theirs" });
  });

  it("shows another device's edit made just before a send when the reload after it fails", async () => {
    server.failingReloads = 1;
    store.rename("Mine");
    await vi.advanceTimersByTimeAsync(SEND - 5);
    server.commit({ notes: "Theirs" });
    await vi.advanceTimersByTimeAsync(1000);

    expect(store.workout).toMatchObject({ name: "Mine", notes: "Theirs" });
  });

  it("shows another device's edit made just before a send when the next send fails", async () => {
    server.sends = 1;
    store.rename("Mine");
    await vi.advanceTimersByTimeAsync(SEND - 5);
    server.commit({ notes: "Theirs" });
    await vi.advanceTimersByTimeAsync(25);
    store.rename("Mine again");
    await vi.advanceTimersByTimeAsync(1000);

    expect(store.offline).toBe(true);
    expect(store.pending).toHaveLength(1);
    expect(store.workout).toMatchObject({
      name: "Mine again",
      notes: "Theirs",
    });
  });

  it("shows another device's edit made during a send that fails, and sends the own edit later", async () => {
    server.sends = 0;
    store.rename("Mine");
    await vi.advanceTimersByTimeAsync(SEND + 10);
    server.commit({ notes: "Theirs" });
    await vi.advanceTimersByTimeAsync(1000);

    expect(store.workout).toMatchObject({ name: "Mine", notes: "Theirs" });
    expect(server.workout.name).toBe("Original");

    server.sends = Infinity;
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.workout).toMatchObject({ name: "Mine", notes: "Theirs" });
    expect(store.pending).toEqual([]);
  });

  it("sees at once that the workout was finished elsewhere while a send hangs", async () => {
    server.delays.answer = 15_000;
    store.rename("Mine");
    await vi.advanceTimersByTimeAsync(SEND + 100);
    server.commit({ status: "finished" });
    await vi.advanceTimersByTimeAsync(100);

    expect(store.workout.status).toBe("finished");
  });

  describe("discarded elsewhere", () => {
    /** Its row is gone from the server, which answers every request about it with 404. */
    const gone = () =>
      Response.json(
        { message: "Workout not found", error: "Not Found", statusCode: 404 },
        { status: 404 },
      );
    /** A proxy that has no server to send the request to. */
    const noServer = () => new Response("404 page not found", { status: 404 });

    function answerWith(answer: () => Response) {
      const fetch = vi.fn(async () => answer());
      vi.stubGlobal("fetch", fetch);
      return fetch;
    }

    it("closes at once, and sends no more edits", async () => {
      store.rename("Mine");
      const fetch = answerWith(gone);
      server.commit({ status: "discarded" });
      await vi.advanceTimersByTimeAsync(20_000);

      expect(store.workout.status).toBe("discarded");
      expect(store.pending).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      await store.settle();
    });

    it("closes when the reload after a lost connection does not find it", async () => {
      answerWith(gone);
      await store.refresh().catch(() => {});

      expect(store.workout.status).toBe("discarded");
    });

    it("closes when an edit does not find it, and keeps the edit in the browser", async () => {
      vi.mocked(persistStrengthOps).mockClear();
      const fetch = answerWith(gone);
      store.rename("Mine");
      await vi.advanceTimersByTimeAsync(20_000);

      expect(store.workout.status).toBe("discarded");
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(persistStrengthOps).toHaveBeenCalledExactlyOnceWith(
        "workout",
        [expect.objectContaining({ name: "Mine" })],
        [],
      );
    });

    it("stays open when a proxy answers 404, and sends the edit later", async () => {
      answerWith(noServer);
      store.rename("Mine");
      await store.refresh().catch(() => {});
      await vi.advanceTimersByTimeAsync(20_000);

      expect(store.workout).toMatchObject({ status: "active", name: "Mine" });
      expect(store.pending).toHaveLength(1);

      vi.stubGlobal("fetch", server.fetch);
      await vi.advanceTimersByTimeAsync(6000);
      expect(store.pending).toEqual([]);
      expect(server.workout.name).toBe("Mine");
    });
  });

  it.each([1, 30, 60])(
    "drops only edit %i of 60 when the server refuses it, and saves the rest",
    async (invalid) => {
      const edits = Array.from({ length: 60 }, (_, index) =>
        index + 1 === invalid ? INVALID : `Edit ${index + 1}`,
      );
      for (const name of edits) store.rename(name);
      const settled = vi.fn();
      void store.settle().then(settled);
      const names: unknown[] = [];
      const commit = server.commit;
      server.commit = (changes) => {
        names.push(changes.name);
        commit(changes);
      };
      vi.mocked(persistStrengthOps).mockClear();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(settled).toHaveBeenCalled();
      expect(store.offline).toBe(false);
      expect(names).toEqual(edits.filter((name) => name !== INVALID));
      expect(store.workout.name).toBe(names.at(-1));
      const removed = vi
        .mocked(persistStrengthOps)
        .mock.calls.flatMap(([, , opIds]) => opIds);
      expect(new Set(removed).size).toBe(60);
    },
  );

  it("keeps an accepted edit when an older reload answers after it", async () => {
    store.rename("Mine");
    await vi.advanceTimersByTimeAsync(SEND - 10);
    server.delays.reload = 80;
    const older = vi.fn();
    void store.refresh().then(older);
    await vi.advanceTimersByTimeAsync(20);
    server.delays.reload = 1000;
    await vi.advanceTimersByTimeAsync(80);
    expect(older).toHaveBeenCalled();
    expect(store.pending).toEqual([]);
    expect(store.workout.name).toBe("Mine");

    await vi.advanceTimersByTimeAsync(2000);
    expect(store.workout).toMatchObject({ name: "Mine", revision: 2 });
  });

  describe("leaving the page while it saves", () => {
    const NOT_SAVED = "Workout edits not saved";
    /** The edits kept in the browser. */
    let kept: Op[];

    beforeEach(() => {
      kept = [];
      vi.mocked(readStrengthOps).mockImplementation(async () => [...kept]);
      vi.mocked(persistStrengthOps).mockImplementation(
        async (_id, added, removed) => {
          kept = [...kept, ...added].filter(
            ({ opId }) => !removed.includes(opId),
          );
        },
      );
      server.delays.answer = 3000;
    });

    afterEach(() => {
      vi.mocked(persistStrengthOps).mockReset().mockResolvedValue(undefined);
    });

    /**
    Settles and says how it ended. Without the limit on sends, a loop that never waits for anything would
    block this thread, and no test timeout could stop it.
    */
    function settle() {
      const flush = store.flush.bind(store);
      let calls = 0;
      vi.spyOn(store, "flush").mockImplementation(() => {
        if (++calls > 100) throw new Error("settle() never ends");
        return flush();
      });
      return store.settle().then(
        () => "settled",
        (error: Error) => error.message,
      );
    }

    /** Opens the workout again and waits until its edits are sent. */
    async function reopen() {
      store = new WorkoutStore(
        structuredClone({ workout: server.workout }) as unknown as WorkoutDoc,
      );
      void store.restore();
      await vi.advanceTimersByTimeAsync(10_000);
    }

    it("does not settle with an edit left, and sends it when opened again", async () => {
      store.rename("First");
      await vi.advanceTimersByTimeAsync(SEND + 100);
      store.rename("Second");
      const settled = settle();
      await vi.advanceTimersByTimeAsync(100);
      store.dispose();
      await vi.advanceTimersByTimeAsync(5000);

      expect(await settled).toBe(NOT_SAVED);
      expect(server.workout.name).toBe("First");
      expect(kept).toMatchObject([{ name: "Second" }]);

      await reopen();
      expect(server.workout.name).toBe("Second");
      expect(kept).toEqual([]);
    });

    it("does not settle after the first 50 of 60 edits, and sends the rest when opened again", async () => {
      for (let edit = 1; edit <= 60; edit++) store.rename(`Edit ${edit}`);
      const settled = settle();
      await vi.advanceTimersByTimeAsync(100);
      store.dispose();
      await vi.advanceTimersByTimeAsync(5000);

      expect(await settled).toBe(NOT_SAVED);
      expect(server.workout.name).toBe("Edit 50");
      expect(kept).toHaveLength(10);

      await reopen();
      expect(server.workout.name).toBe("Edit 60");
      expect(kept).toEqual([]);
    });

    it("does not settle when closed before the first send", async () => {
      store.rename("Mine");
      const settled = settle();
      store.dispose();
      await vi.advanceTimersByTimeAsync(5000);

      expect(await settled).toBe(NOT_SAVED);
      expect(server.workout.name).toBe("Original");
      expect(kept).toHaveLength(1);
    });

    it("does not settle when closed before the edits of an earlier visit are read", async () => {
      store.rename("Earlier");
      store.dispose();
      await vi.advanceTimersByTimeAsync(0);
      store = new WorkoutStore(
        structuredClone({ workout: server.workout }) as unknown as WorkoutDoc,
      );
      const settled = settle();
      store.dispose();
      await vi.advanceTimersByTimeAsync(5000);

      expect(await settled).toBe(NOT_SAVED);
      expect(kept).toHaveLength(1);
    });

    it("settles when the last edits are accepted after closing", async () => {
      store.rename("Mine");
      const settled = settle();
      await vi.advanceTimersByTimeAsync(100);
      store.dispose();
      await vi.advanceTimersByTimeAsync(5000);

      expect(await settled).toBe("settled");
      expect(server.workout.name).toBe("Mine");
      expect(kept).toEqual([]);
    });
  });
});

describe("supersets", () => {
  /** The superset of each exercise as a letter, "-" for none. */
  const supersets = (store: WorkoutStore) => {
    const keys: string[] = [];
    return store.workout.blocks
      .map(({ supersetKey }) => {
        if (!supersetKey) return "-";
        if (!keys.includes(supersetKey)) keys.push(supersetKey);
        return "ABC"[keys.indexOf(supersetKey)];
      })
      .join("");
  };

  function start(keys: (string | null)[]) {
    const store = new WorkoutStore({
      workout: {
        id: "workout",
        revision: 1,
        status: "active",
        blocks: keys.map((supersetKey, index) => ({
          id: `block-${index}`,
          exerciseId: "squat",
          position: index,
          supersetKey,
          restSeconds: null,
          note: null,
          sets: [],
        })),
      },
    } as unknown as WorkoutDoc);
    onTestFinished(() => store.dispose());
    return store;
  }

  it("adds a third exercise to a superset", () => {
    const store = start([null, null, null]);
    store.toggleSuperset(store.workout.blocks[0]);
    store.toggleSuperset(store.workout.blocks[1]);
    expect(supersets(store)).toBe("AAA");
  });

  it("joins two supersets", () => {
    const store = start(["one", "one", "two", "two"]);
    store.toggleSuperset(store.workout.blocks[1]);
    expect(supersets(store)).toBe("AAAA");
  });

  it("leaves no superset of one exercise when splitting", () => {
    const store = start(["one", "one", "one"]);
    store.toggleSuperset(store.workout.blocks[1]);
    expect(supersets(store)).toBe("AA-");
    store.toggleSuperset(store.workout.blocks[0]);
    expect(supersets(store)).toBe("---");
  });

  it("leaves no superset of one exercise when its partner is removed", () => {
    const store = start(["one", "one", "one"]);
    store.removeBlock("block-1");
    expect(supersets(store)).toBe("AA");
    store.removeBlock("block-0");
    expect(supersets(store)).toBe("-");
  });

  it("splits a superset of four into two", () => {
    const store = start(["one", "one", "one", "one"]);
    store.toggleSuperset(store.workout.blocks[1]);
    expect(supersets(store)).toBe("AABB");
  });
});
