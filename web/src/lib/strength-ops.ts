import type { Op } from "#lib/workout-store.svelte.ts";

const storeName = "workout-ops";
const storageKey = (id: string) => `kondis.workout-ops.${id}`;

type StoredOp = Op & { workoutId: string };
let connection: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  return (connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("kondis-strength", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, {
        keyPath: ["workoutId", "opId"],
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Strength storage is busy"));
  }));
}

function readLegacy(id: string): Op[] {
  try {
    return JSON.parse(localStorage.getItem(storageKey(id)) ?? "[]") as Op[];
  } catch {
    return [];
  }
}

export async function readStrengthOps(id: string): Promise<Op[]> {
  const legacy = readLegacy(id);
  try {
    const db = await database();
    const records = await new Promise<StoredOp[]>((resolve, reject) => {
      const request = db
        .transaction(storeName)
        .objectStore(storeName)
        .getAll(IDBKeyRange.bound([id, ""], [id, "\uffff"]));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const ops = new Map(legacy.map((op) => [op.opId, op]));
    for (const { workoutId: _, ...op } of records) ops.set(op.opId, op);
    return [...ops.values()].sort((a, b) => a.at.localeCompare(b.at));
  } catch {
    return legacy;
  }
}

export async function persistStrengthOps(
  id: string,
  added: Op[],
  removed: string[],
) {
  let saved = false;
  try {
    const db = await database();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      for (const op of added) store.put({ ...op, workoutId: id });
      for (const opId of removed) store.delete([id, opId]);
    });
    saved = true;
  } catch {
    // Keep edits in the legacy store if IndexedDB is unavailable.
  }
  try {
    const ops = new Map(readLegacy(id).map((op) => [op.opId, op]));
    if (!saved) for (const op of added) ops.set(op.opId, op);
    for (const opId of removed) ops.delete(opId);
    if (ops.size)
      localStorage.setItem(storageKey(id), JSON.stringify([...ops.values()]));
    else localStorage.removeItem(storageKey(id));
  } catch {
    // Both stores may be blocked by browser settings.
  }
}
