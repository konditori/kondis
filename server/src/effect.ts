import { Cause, Effect, Exit } from 'effect';
import { InfrastructureError } from 'src/errors';

/**
Adapt a database or platform operation. A rejection becomes an `InfrastructureError` that keeps the
original error as its cause, so the Promise edge can rethrow it unchanged.
*/
export const fromPromise = <A>(operation: () => PromiseLike<A>): Effect.Effect<A, InfrastructureError> =>
  Effect.tryPromise({
    try: () => Promise.resolve(operation()),
    catch: InfrastructureError.from,
  });

/**
Re-raise a typed error that a Promise API threw through its rejection, such as a rate limit, instead of
reporting it as an infrastructure failure.
*/
export const liftCause =
  <E>(errorClass: abstract new (...args: never[]) => E) =>
  <A, R>(self: Effect.Effect<A, InfrastructureError, R>): Effect.Effect<A, InfrastructureError | E, R> =>
    Effect.catchIf(
      self,
      (error) => error.cause instanceof errorClass,
      (error) => Effect.fail(error.cause as E),
    );

/**
The error a Promise caller sees: domain errors as they are, infrastructure failures as the original rejection.
*/
const toRejection = (failure: unknown): unknown =>
  failure instanceof InfrastructureError ? toRejection(failure.cause) : failure;

/**
The most relevant error of a failed Effect, as a Promise caller or a log line should see it.
*/
export const squashCause = (cause: Cause.Cause<unknown>): unknown => toRejection(Cause.squash(cause));

/**
Framework callbacks consume rejected promises and inspect the underlying domain error.
*/
export async function runEffect<A, E>(program: Effect.Effect<A, E>): Promise<A> {
  const exit = await Effect.runPromiseExit(program);
  if (Exit.isFailure(exit)) {
    throw squashCause(exit.cause);
  }
  return exit.value;
}

/**
Methods that may return a Promise, including ones that sometimes answer synchronously.
*/
type PromiseMethods<T> = {
  [
    K in keyof T as T[K] extends (...args: never[]) => infer R
      ? [Extract<R, PromiseLike<unknown>>] extends [never]
        ? never
        : K
      : never
  ]: T[K];
};

type SyncMethodKeys<T> = Exclude<
  { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T],
  keyof PromiseMethods<T>
>;

/**
The Effect view of a Promise-based repository: every Promise-returning method returns an Effect that fails
with `InfrastructureError`. Synchronous members are left out unless they are named, so they cannot be
mistaken for Effects.
*/
export type EffectRepository<T, S extends keyof T = never> = {
  readonly [K in keyof PromiseMethods<T>]: PromiseMethods<T>[K] extends (...args: infer P) => infer R
    ? (...args: P) => Effect.Effect<Awaited<R>, InfrastructureError>
    : never;
} & Readonly<Pick<T, S>>;

/**
Wrap a Promise-based repository so services compose its methods as Effects. The method is looked up and
called only when the Effect runs, so the Effect stays lazy and can be retried. Methods listed in `sync`
are passed through and called directly.
*/
export function effectRepository<T extends object, const S extends SyncMethodKeys<T> = never>(
  repository: T,
  options: { sync?: readonly S[] } = {},
): EffectRepository<T, S> {
  const sync = new Set<PropertyKey>(options.sync);
  return new Proxy(repository, {
    get(target, property) {
      if (typeof property === 'symbol' || property === 'then') {
        return Reflect.get(target, property, target);
      }
      if (sync.has(property)) {
        return (...args: unknown[]): unknown =>
          Reflect.apply(Reflect.get(target, property, target) as (...args: unknown[]) => unknown, target, args);
      }
      return (...args: unknown[]) =>
        fromPromise(() => {
          const member: unknown = Reflect.get(target, property, target);
          if (typeof member !== 'function') {
            throw new TypeError(`${property} is not a repository method`);
          }
          return Reflect.apply(member, target, args) as PromiseLike<unknown>;
        });
    },
  }) as unknown as EffectRepository<T, S>;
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
