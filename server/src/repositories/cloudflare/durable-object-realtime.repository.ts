import { type ArgsOf, type EmitEvent, RealtimeRepository } from 'src/contracts/realtime.repository';
import { serializeRealtimeEvent } from 'src/realtime/protocol';

export const REALTIME_DURABLE_OBJECT_NAME = 'global';

export type RealtimeFetcher = { fetch: (request: Request | string, init?: RequestInit) => Promise<Response> };

export type DurableObjectNamespaceBinding = {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => RealtimeFetcher;
};

export type RealtimeBindings = {
  REALTIME?: DurableObjectNamespaceBinding;
  // Self-hosted replicas reach the primary process's realtime Durable Object through this service.
  REALTIME_SERVICE?: RealtimeFetcher;
};

// The realtime Durable Object namespace, local or reached through the primary's realtime service.
export const realtimeNamespace = (env: RealtimeBindings): DurableObjectNamespaceBinding | undefined => {
  if (env.REALTIME) {
    return env.REALTIME;
  }
  const service = env.REALTIME_SERVICE;
  return service && { idFromName: (name) => name, get: () => service };
};

export class DurableObjectRealtimeRepository extends RealtimeRepository {
  constructor(private readonly namespace: DurableObjectNamespaceBinding) {
    super();
  }

  async emit<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Promise<void> {
    try {
      const response = await this.namespace
        .get(this.namespace.idFromName(REALTIME_DURABLE_OBJECT_NAME))
        .fetch('https://realtime.internal/publish', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(serializeRealtimeEvent(event, ...args)),
        });
      if (!response.ok) {
        throw new Error(`Realtime Durable Object returned ${response.status}`);
      }
    } catch (error) {
      console.warn(`Realtime event ${event} was not delivered`, error);
    }
  }
}
