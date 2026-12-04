import { describe, expect, it } from 'vitest';

import { RequestScope } from 'src/cloudflare/request-scope';

class Counter {
  constructor(private readonly start: number) {}

  next(step: number) {
    return this.start + step;
  }
}

describe(RequestScope.name, () => {
  it('forwards property reads and bound methods to the current request', async () => {
    const scope = new RequestScope<{ counter: Counter }>();
    const counter = scope.forward((value) => value.counter);

    const results = await Promise.all([
      scope.run({ counter: new Counter(10) }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return counter.next(1);
      }),
      scope.run({ counter: new Counter(20) }, () => Promise.resolve(counter.next(1))),
    ]);

    expect(results).toEqual([11, 21]);
    expect(scope.run({ counter: new Counter(0) }, () => 'next' in counter)).toBe(true);
  });

  it('refuses to resolve outside a request', () => {
    const scope = new RequestScope<{ counter: Counter }>();
    const counter = scope.forward((value) => value.counter);

    expect(() => counter.next(1)).toThrow('No request is in scope');
  });
});
