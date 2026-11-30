import { Cause, Effect, Exit } from 'effect';

class NonErrorFailure extends Error {
  constructor(cause: unknown) {
    super(String(cause), { cause });
  }
}

/**
Adapt a database or platform operation, keeping its original error for HTTP and transaction handlers.
*/
export const fromPromise = <A>(operation: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve(operation()),
    catch: (cause) => (cause instanceof Error ? cause : new NonErrorFailure(cause)),
  });

/**
Framework callbacks consume rejected promises and inspect the underlying domain exception.
*/
export async function runEffect<A, E>(program: Effect.Effect<A, E>): Promise<A> {
  const exit = await Effect.runPromiseExit(program);
  if (Exit.isFailure(exit)) {
    const failure = Cause.squash(exit.cause);
    throw failure instanceof NonErrorFailure ? failure.cause : failure;
  }
  return exit.value;
}

export type PromiseService<T> = {
  [K in keyof T]: T[K] extends (...args: infer P) => Effect.Effect<infer A, infer _E>
    ? (...args: P) => Promise<A>
    : T[K];
};

/**
Expose Effect services to Promise-based host callbacks. Methods run with the original instance as receiver.
*/
export function promiseService<T extends object>(service: T): PromiseService<T> {
  return new Proxy(service, {
    get(target, property) {
      const member = Reflect.get(target, property, target);
      if (typeof member !== 'function') {
        return member;
      }
      return (...args: unknown[]) => {
        const value: unknown = Reflect.apply(member, target, args);
        return Effect.isEffect(value) ? runEffect(value as Effect.Effect<unknown, unknown>) : value;
      };
    },
  }) as PromiseService<T>;
}

export function scopedResource<R extends { close(): Promise<void> }, A, E>(
  acquire: () => R,
  use: (resource: R) => Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  const resource = Effect.acquireRelease(Effect.sync(acquire), (value) =>
    Effect.orDie(fromPromise(() => value.close())),
  );
  return Effect.scoped(Effect.flatMap(resource, use));
}

export function withResource<R extends { close(): Promise<void> }, A>(
  acquire: () => R,
  use: (resource: R) => PromiseLike<A>,
): Promise<A> {
  return runEffect(scopedResource(acquire, (value) => fromPromise(() => use(value))));
}
