import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request values for objects that live for the whole isolate.
 *
 * A Worker opens its database connection and builds its services for each request, but the
 * routes that use them only need to be registered once. `forward` returns a stand-in that
 * resolves the current request's object on every property read, so long-lived route handlers
 * always reach the services of the request they are serving.
 */
export class RequestScope<T> {
  readonly #storage = new AsyncLocalStorage<T>();

  run<R>(value: T, callback: () => R): R {
    return this.#storage.run(value, callback);
  }

  current(): T {
    const value = this.#storage.getStore();
    if (value === undefined) {
      throw new Error('No request is in scope');
    }
    return value;
  }

  forward<U extends object>(select: (value: T) => U): U {
    const target = () => select(this.current());
    return new Proxy({} as U, {
      get: (_stand, key) => {
        const current = target();
        const value: unknown = Reflect.get(current, key, current);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(current) : value;
      },
      has: (_stand, key) => Reflect.has(target(), key),
    });
  }
}
