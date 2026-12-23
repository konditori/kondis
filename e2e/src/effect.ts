import { Micro } from 'effect';

export const fromPromise = <A>(operation: () => PromiseLike<A>) =>
  Micro.tryPromise({ try: operation, catch: (cause) => cause });

export async function runEffect<A, E>(program: Micro.Micro<A, E>): Promise<A> {
  const exit = await Micro.runPromiseExit(program);
  if (Micro.exitIsFailure(exit)) {
    throw Micro.causeSquash(exit.cause);
  }
  return exit.value;
}
